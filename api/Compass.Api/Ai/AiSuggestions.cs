using System.Text.Json;
using Compass.Api.Data;
using Compass.Api.Tickers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Compass.Api.Ai;

/// <summary>
/// A request for a Suggestion or a Review (ADR 0012), through one engine: refused with a problem
/// response before the model is reached, or counted and handed to the model, whose answer is
/// streamed back.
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
        var kind = body.Kind == "review" ? AiRequestKind.Review : AiRequestKind.Suggestion;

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
            kind,
            found.Response,
            horizons.ToDictionary(pair => pair.Key, pair => pair.Value.Years),
            kind == AiRequestKind.Review ? EveryScenario(body.Assumptions!) : null);
        var horizonFrom = horizons.ToDictionary(pair => pair.Key, pair => pair.Value.From);
        // Never under a second: at zero the stream would do nothing but send keep-alives.
        var keepAlive = TimeSpan.FromSeconds(Math.Max(1, options.Value.KeepAliveSeconds));
        return new AnswerStream(
            model, request, horizonFrom, new AllowedSources(options.Value.Sources), clock, keepAlive, logger);
    }

    private static Dictionary<string, string[]> Validate(AiRequestBody body)
    {
        var errors = new Dictionary<string, string[]>();
        switch (body.Kind)
        {
            case "suggestion" when body.Assumptions is not null:
                errors["assumptions"] = ["A Suggestion is not given the user's assumptions."];
                break;
            case "review" when body.Assumptions is null:
                errors["assumptions"] = ["A Review is given the user's assumptions."];
                break;
            case "suggestion" or "review":
                break;
            default:
                errors["kind"] = ["The kind of request is suggestion or review."];
                break;
        }
        foreach (var (name, assumptions) in body.Assumptions ?? new Dictionary<string, UserAssumptions>())
        {
            if (!Scenario.Names.Contains(name)) errors[$"assumptions.{name}"] = ["A Scenario is named bear, base or bull."];
            else if (assumptions?.ExitMultiple?.Kind is not (null or Scenario.Pe or Scenario.Ps))
            {
                errors[$"assumptions.{name}.exitMultiple.kind"] = ["The kind of exit multiple is pe or ps."];
            }
        }
        foreach (var (name, horizon) in body.Horizons ?? new Dictionary<string, int?>())
        {
            if (!Scenario.Names.Contains(name)) errors[$"horizons.{name}"] = ["A Scenario is named bear, base or bull."];
            else if (horizon < 1) errors[$"horizons.{name}"] = ["The horizon is a whole number of years, at least 1."];
        }
        return errors;
    }

    /// <summary>Every one of Bear, Base and Bull: one the page left out, or sent null, is all blanks.</summary>
    private static Dictionary<string, UserAssumptions> EveryScenario(IReadOnlyDictionary<string, UserAssumptions> sent) =>
        Scenario.Names.ToDictionary(
            name => name,
            name => sent.TryGetValue(name, out var assumptions) && assumptions is not null
                ? assumptions
                : new UserAssumptions(null, null, null, null));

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
    /// The answer as a stream of JSON lines: the steps the request is in, the summary in pieces as
    /// it is written, then one terminal event, the proposal or a failure, which says whether the
    /// model declined or something went wrong. Once the stream has begun its status is sent, so a
    /// failure can only be told this way. Between them, a keep-alive whenever the stream has been
    /// quiet for the interval: the model can think for longer than CloudFront waits for a byte.
    /// The proposal carries the Horizons the model was told, and where each came from, so the page
    /// need not work it out again.
    /// </summary>
    private sealed class AnswerStream(
        IAiModel model,
        AiModelRequest request,
        IReadOnlyDictionary<string, string> horizonFrom,
        AllowedSources allowed,
        TimeProvider clock,
        TimeSpan keepAlive,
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
            string? step = null;
            var lastWrite = clock.GetUtcNow();
            IAsyncEnumerator<AiModelEvent>? events = null;
            Task<bool>? next = null;
            try
            {
                await StepAsync("filedFigures");
                events = model.AnswerAsync(request, cancellationToken).GetAsyncEnumerator(cancellationToken);
                while (await NextAsync())
                {
                    switch (events.Current)
                    {
                        case AiModelEvent.Declined:
                            logger.LogWarning("The AI model declined to answer for {Ticker}.", request.Ticker);
                            await FailAsync("declined");
                            return;
                        case AiModelEvent.Unavailable:
                            logger.LogWarning("The AI model was unavailable to answer for {Ticker}.", request.Ticker);
                            await FailAsync("unavailable");
                            return;
                        case AiModelEvent.Searching:
                            await StepAsync("searching");
                            break;
                        case AiModelEvent.Searched search:
                            searched.UnionWith(search.Urls);
                            await StepAsync("readingResults");
                            break;
                        case AiModelEvent.Text { Piece: var piece }:
                            await StepAsync("writing");
                            var text = reader.Read(piece);
                            if (text.Length == 0) break;
                            await WriteAsync(new { type = "summary", text });
                            streamed = true;
                            break;
                    }
                }
                // Closed here, not only in the finally, so a port that fails as it closes fails
                // the answer it gave rather than ending the stream with no terminal event.
                await CloseAsync();
            }
            catch (Exception failure) when (!cancellationToken.IsCancellationRequested)
            {
                logger.LogError(failure, "The AI model failed to answer for {Ticker}.", request.Ticker);
                await FailAsync("error");
                return;
            }
            finally
            {
                // Reached here still open only after a terminal failure was written, or once the
                // user left: a port that fails as it closes must not abort the stream after it.
                try
                {
                    await CloseAsync();
                }
                catch (Exception failure) when (!cancellationToken.IsCancellationRequested)
                {
                    logger.LogError(failure, "The AI model's answer for {Ticker} failed to close.", request.Ticker);
                }
                catch (Exception)
                {
                    // The user left: nobody is reading.
                }
            }

            if (AiAnswer.Check(reader.Document, request.Horizons, allowed, searched, request.Assumptions) is not { } checkedAnswer)
            {
                logger.LogWarning("The AI model's answer for {Ticker} failed the check and was not passed on.", request.Ticker);
                await FailAsync("error");
                return;
            }

            if (!streamed && checkedAnswer.Summary.Length > 0) await WriteAsync(new { type = "summary", text = checkedAnswer.Summary });
            await WriteAsync(new
            {
                type = "proposal",
                horizons = request.Horizons,
                horizonFrom,
                figures = checkedAnswer.Figures,
                noRecentSources = checkedAnswer.NoRecentSources,
            });

            // The model's next event, with a keep-alive written each time the stream has been
            // quiet for the interval while it is awaited.
            async Task<bool> NextAsync()
            {
                next = events.MoveNextAsync().AsTask();
                while (true)
                {
                    // Taken before any keep-alive, so writes as slow as the interval cannot keep
                    // an event that is ready from being read.
                    if (next.IsCompleted) return await next;
                    var quiet = keepAlive - (clock.GetUtcNow() - lastWrite);
                    if (quiet <= TimeSpan.Zero)
                    {
                        await WriteAsync(new { type = "keepAlive" });
                        continue;
                    }
                    using var tick = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    var first = await Task.WhenAny(next, Task.Delay(quiet, clock, tick.Token));
                    await tick.CancelAsync();
                    cancellationToken.ThrowIfCancellationRequested();
                    if (first == next) return await next;
                }
            }

            // An enumerator cannot be disposed while it is still being moved on, as it may be when
            // the user leaves: the port was handed the same token, so it ends soon after.
            async Task CloseAsync()
            {
                if (events is null) return;
                var closing = events;
                events = null;
                try
                {
                    if (next is not null) await next;
                }
                catch (Exception)
                {
                    // Reported where it was first awaited, or the user left and nobody is reading.
                }
                await closing.DisposeAsync();
            }

            Task FailAsync(string reason) => WriteAsync(new { type = "failed", reason });

            // Each step replaces the last on the page, so one is sent only when it changes, and
            // none once the prose has begun.
            async Task StepAsync(string now)
            {
                if (step == now || streamed) return;
                step = now;
                await WriteAsync(new { type = "step", step });
            }

            async Task WriteAsync(object streamEvent)
            {
                await http.Response.WriteAsync(JsonSerializer.Serialize(streamEvent, Json) + "\n", cancellationToken);
                await http.Response.Body.FlushAsync(cancellationToken);
                lastWrite = clock.GetUtcNow();
            }
        }
    }
}
