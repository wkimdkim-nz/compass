using System.Text.Json;
using Compass.Api.Data;
using Compass.Api.Tickers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Compass.Api.Ai;

/// <summary>
/// A request for a Suggestion (ADR 0012): refused with a problem response before the model is
/// reached, or counted and handed to the model, whose answer is streamed back.
/// </summary>
public sealed class AiSuggestions(
    IOptions<ClaudeOptions> options,
    TickerLookup lookup,
    AppDbContext db,
    TimeProvider clock,
    IServiceProvider services,
    ILogger<AiSuggestions> logger)
{
    public async Task<IResult> AskAsync(Guid userId, string ticker, AiRequestBody body, CancellationToken cancellationToken)
    {
        var errors = Validate(body);
        if (errors.Count > 0) return Results.ValidationProblem(errors);

        // A key with nothing behind the port could not answer, so it is not set up either.
        var model = services.GetService<IAiModel>();
        if (!options.Value.IsConfigured || model is null)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status503ServiceUnavailable,
                detail: "Suggest and Review are not set up on this server.");
        }

        // Decided here, not taken from the browser: the lookup is the only thing that resolves a Company.
        var company = await lookup.LookUpAsync(ticker, cancellationToken);
        if (company is TickerLookupResult.Failed failed) return TickerEndpoints.Problem(failed);
        var found = (TickerLookupResult.Found)company;

        var today = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        if (!await ClaimAsync(userId, today, cancellationToken))
        {
            return Results.Problem(
                statusCode: StatusCodes.Status429TooManyRequests,
                detail: "Today's requests are used. They reset at midnight UTC.",
                extensions: new Dictionary<string, object?>
                {
                    ["resetsAt"] = new DateTimeOffset(today.AddDays(1), TimeOnly.MinValue, TimeSpan.Zero),
                });
        }

        var horizons = Horizons.Resolve(body.Horizons);
        var request = AiModelRequest.For(
            AiRequestKind.Suggestion,
            found.Response,
            horizons.ToDictionary(pair => pair.Key, pair => pair.Value.Years));
        var horizonFrom = horizons.ToDictionary(pair => pair.Key, pair => pair.Value.From);
        return new AnswerStream(model, request, horizonFrom, new AllowedSources(options.Value.Sources), logger);
    }

    private static Dictionary<string, string[]> Validate(AiRequestBody body)
    {
        var errors = new Dictionary<string, string[]>();
        if (!string.Equals(body.Kind, "suggestion", StringComparison.Ordinal))
        {
            errors["kind"] = ["The kind of request is suggestion."];
        }
        foreach (var (name, horizon) in body.Horizons ?? new Dictionary<string, int?>())
        {
            if (!Scenario.Names.Contains(name)) errors[$"horizons.{name}"] = ["A Scenario is named bear, base or bull."];
            else if (horizon < 1) errors[$"horizons.{name}"] = ["The horizon is a whole number of years, at least 1."];
        }
        return errors;
    }

    /// <summary>
    /// Counts the request against today's limit, if any of it is left, in one statement: so two
    /// requests at once cannot both take the last one. Counted here, as the request is handed to
    /// the model, so a failed answer counts and a refused request does not.
    /// </summary>
    private async Task<bool> ClaimAsync(Guid userId, DateOnly today, CancellationToken cancellationToken)
    {
        var limit = options.Value.DailyLimit;
        if (limit < 1) return false;

        var counted = await db.Database.SqlQuery<int>($"""
            INSERT INTO ai_usage (user_id, day, requests) VALUES ({userId}, {today}, 1)
            ON CONFLICT (user_id, day) DO UPDATE SET requests = ai_usage.requests + 1
            WHERE ai_usage.requests < {limit}
            RETURNING requests AS "Value"
            """).ToListAsync(cancellationToken);
        return counted.Count == 1;
    }

    /// <summary>
    /// The answer as a stream of JSON lines: the summary in pieces as it is written, then one
    /// terminal event, the proposal or a failure. Once the stream has begun its status is sent, so
    /// a failure can only be told this way. The proposal carries the Horizons the model was told,
    /// and where each came from, so the page need not work it out again.
    /// </summary>
    private sealed class AnswerStream(
        IAiModel model,
        AiModelRequest request,
        IReadOnlyDictionary<string, string> horizonFrom,
        AllowedSources allowed,
        ILogger logger) : IResult
    {
        private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

        public async Task ExecuteAsync(HttpContext http)
        {
            var cancellationToken = http.RequestAborted;
            http.Response.ContentType = "application/x-ndjson";
            await http.Response.StartAsync(cancellationToken);

            var reader = new SummaryReader();
            var streamed = false;
            var searched = new HashSet<string>(StringComparer.Ordinal);
            try
            {
                await foreach (var modelEvent in model.AnswerAsync(request, cancellationToken))
                {
                    switch (modelEvent)
                    {
                        case AiModelEvent.Searched search:
                            searched.UnionWith(search.Urls);
                            break;
                        case AiModelEvent.Text { Piece: var piece }:
                            var text = reader.Read(piece);
                            if (text.Length == 0) break;
                            await WriteAsync(new { type = "summary", text });
                            streamed = true;
                            break;
                    }
                }
            }
            catch (Exception failure) when (!cancellationToken.IsCancellationRequested)
            {
                logger.LogError(failure, "The AI model failed to answer for {Ticker}.", request.Ticker);
                await WriteAsync(new { type = "failed" });
                return;
            }

            if (AiAnswer.Check(reader.Document, request.Horizons, allowed, searched) is not { } answer)
            {
                logger.LogWarning("The AI model's answer for {Ticker} failed the check and was not passed on.", request.Ticker);
                await WriteAsync(new { type = "failed" });
                return;
            }

            if (!streamed && answer.Summary.Length > 0) await WriteAsync(new { type = "summary", text = answer.Summary });
            await WriteAsync(new
            {
                type = "proposal",
                horizons = request.Horizons,
                horizonFrom,
                figures = answer.Figures,
                noRecentSources = answer.NoRecentSources,
            });

            async Task WriteAsync(object streamEvent)
            {
                await http.Response.WriteAsync(JsonSerializer.Serialize(streamEvent, Json) + "\n", cancellationToken);
                await http.Response.Body.FlushAsync(cancellationToken);
            }
        }
    }
}
