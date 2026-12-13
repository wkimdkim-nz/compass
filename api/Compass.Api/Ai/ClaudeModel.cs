using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Anthropic;
using Anthropic.Exceptions;
using Anthropic.Models.Messages;
using Compass.Api.Data;
using Microsoft.Extensions.Options;

namespace Compass.Api.Ai;

/// <summary>
/// Claude behind the AI model port (ADR 0012), through the official Anthropic SDK. Thin on
/// purpose: it asks, and passes on what Claude writes as it writes it. Checking the answer is
/// Compass's, on the other side of the port. Registered only when there is a key, and never
/// tested automatically: every call costs money and answers differently (#134).
/// </summary>
public sealed class ClaudeModel(IOptions<ClaudeOptions> options, TimeProvider clock) : IAiModel, IDisposable
{
    private readonly AnthropicClient _client = new() { ApiKey = options.Value.ApiKey! };

    public async IAsyncEnumerable<AiModelEvent> AnswerAsync(
        AiModelRequest request,
        [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var settings = options.Value;
        var parameters = new MessageCreateParams
        {
            Model = settings.Model,
            MaxTokens = settings.MaxTokens,
            System = ClaudePrompt.System(request.Kind, settings.Sources),
            Thinking = new ThinkingConfigAdaptive(),
            OutputConfig = new OutputConfig
            {
                Effort = settings.Effort switch
                {
                    "low" => Effort.Low,
                    "high" => Effort.High,
                    "medium" => Effort.Medium,
                    _ => throw new InvalidOperationException($"Claude:Effort is low, medium or high, not '{settings.Effort}'."),
                },
                Format = new JsonOutputFormat { Schema = ClaudePrompt.Schema(request.Kind) },
            },
            // The basic tool, where a search is a plain tool call: on the newer one, which searches
            // by writing code, a cap of two was spent on a repeated first attempt (ADR 0012).
            Tools = [new WebSearchTool20250305 { AllowedDomains = [.. settings.Sources], MaxUses = settings.MaxSearches }],
            Messages = [new UserMessageParam { Content = ClaudePrompt.Figures(request, clock) }],
        };

        // The answer is one JSON document. Prose Claude writes in a text block of its own before
        // the document begins, as it may around a search, would hide the summary from the reader
        // and spoil the document, so a text block is passed on only once the document has begun.
        var begun = false;
        var dropping = false;
        var held = new StringBuilder();
        await using var stream = _client.Messages.CreateStreaming(parameters, cancellationToken).GetAsyncEnumerator(cancellationToken);
        while (true)
        {
            // An enumerator cannot yield from inside a try that catches, so the model's next event
            // is taken here and what it means is decided below.
            RawMessageStreamEvent? streamEvent = null;
            try
            {
                if (!await stream.MoveNextAsync()) yield break;
                streamEvent = stream.Current;
            }
            catch (Exception failure) when (CannotBeAskedNow(failure))
            {
            }
            if (streamEvent is null)
            {
                yield return new AiModelEvent.Unavailable();
                yield break;
            }

            if (streamEvent.TryPickContentBlockStart(out var blockStart))
            {
                held.Clear();
                dropping = false;
                var block = blockStart.ContentBlock;
                if (block.TryPickServerToolUse(out _))
                {
                    yield return new AiModelEvent.Searching();
                }
                else if (block.TryPickWebSearchToolResult(out var result))
                {
                    // A search that failed returned nothing a link could rest on.
                    yield return new AiModelEvent.Searched(
                        result.Content.TryPickWebSearchResultBlocks(out var found) ? [.. found.Select(r => r.Url)] : []);
                }
            }
            else if (streamEvent.TryPickContentBlockDelta(out var blockDelta)
                && blockDelta.Delta.TryPickText(out var text))
            {
                if (begun)
                {
                    yield return new AiModelEvent.Text(text.Text);
                    continue;
                }
                if (dropping) continue;
                held.Append(text.Text);
                var opening = held.ToString().TrimStart();
                if (opening.Length == 0) continue;
                // A block that does not open the document is dropped to its end.
                dropping = opening[0] != '{';
                if (dropping) continue;
                begun = true;
                yield return new AiModelEvent.Text(held.ToString());
            }
            else if (streamEvent.TryPickDelta(out var messageDelta)
                && messageDelta.Delta.StopReason == StopReason.Refusal)
            {
                // No fallback model: a declined request is a failure (#134).
                yield return new AiModelEvent.Declined();
                yield break;
            }
        }
    }

    /// <summary>
    /// Claude cannot take the request now: the month's spending limit is reached, or it is
    /// overloaded or rate-limited. Anything else, a refused request or a bad key, is a fault in
    /// Compass's own setup, and is left to fail as one.
    /// </summary>
    private static bool CannotBeAskedNow(Exception failure) => failure switch
    {
        AnthropicRateLimitException or AnthropicOverloadedException or Anthropic5xxException or AnthropicPaymentRequiredException => true,
        // The spending limit is a 400 like any refused request, told apart by its error code.
        AnthropicServiceException service => $"{service.ErrorCode}".Contains("spend_limit", StringComparison.OrdinalIgnoreCase)
            || (service.ApiMessage ?? "").Contains("usage limit", StringComparison.OrdinalIgnoreCase),
        _ => false,
    };

    public void Dispose() => _client.Dispose();
}

/// <summary>
/// What Claude is told: a fixed prompt the user cannot add to, the figures Compass sends, and the
/// shape of the answer (ADR 0012).
/// </summary>
internal static class ClaudePrompt
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static string System(AiRequestKind kind, IReadOnlyList<string> sources) =>
        Base(sources) + (kind == AiRequestKind.Review ? "\n\n" + Review : "");

    private static string Base(IReadOnlyList<string> sources) => $"""
        You are helping a beginner investor who is using Compass, a stock-projection calculator.
        Compass is a teaching tool: it shows a range of outcomes, never a prediction, and nothing
        you write is investment advice.

        How Compass projects a share price. For each of three Scenarios (bear, base, bull) the user
        makes four guesses about one company over a Horizon of whole years:
        - growthRate: revenue growth per year. Future revenue = TTM revenue x (1 + growthRate)^Horizon.
        - futureNetMargin: net income as a share of revenue at the end of the Horizon. Ignored when
          the exit multiple is a P/S, but give one all the same: it is what would apply on a P/E.
        - exitMultiple: the multiple the market pays at the end of the Horizon, with its kind: "pe"
          (price to earnings) or "ps" (price to sales). Use "ps" where earnings at the end of the
          Horizon would not be a sound base for a P/E.
        - dilutionRate: growth per year in the diluted share count. Negative for a company buying
          back shares.
        All rates and margins are decimals: 0.10 means 10%.

        Your job is to propose those four guesses for bear, base and bull, each with a Rationale.
        The Rationale is what the user learns from, so it matters more than the figure:
        - Write it for someone who does not know why a fast grower earns a higher multiple than a
          slow one. Two to four plain sentences. No jargon without saying what it means.
        - Relate the figure to the company's own filed history that Compass gives you, so the user
          sees how far it departs from the past.
        - For the exit multiple, tie it to the growth and margin you proposed for the same Scenario.
        - Bear, base and bull should be a real range: say what would have to happen for each.

        Every figure states one basis, the strongest that applies, in this order:
        - "sourced": it rests on a page your search returned. Give that page in sources.
        - "filedFigures": it follows from the Base Facts or filed history Compass gave you, such as
          a dilution rate that continues the filed share count. No sources.
        - "generalKnowledge": it rests on what you already know. Say so in the Rationale, say it may
          be out of date, and give no sources.
        An honest "no source found" is far better than an unsourced claim dressed as a sourced one.

        Sources. You can search the web, restricted to {string.Join(", ", sources)}. sec.gov
        carries earnings releases, filed as 8-K exhibits; The Motley Fool carries earnings-call
        transcripts. Look for the latest earnings release and, where one exists, the latest call
        transcript, since Compass's figures stop at the last period filed. Summarise what you read
        in your own words and link it: never reproduce a transcript or an article, or quote more
        than a few words of one.
        - Every source you give must be a URL that appeared in your search results in this
          conversation, exactly as it appeared. Never write a URL from memory.

        Never propose or restate the company's Base Facts (price, revenue, shares) as your own, and
        never change the Horizon: the user set it.

        How to answer. Your whole answer is one JSON document. Its summary comes first: a short
        explanation for the user in plain prose, about 150 to 250 words with no headings or lists,
        of what you found about the company recently and the thinking behind your range. Then the
        figures: exactly twelve, each of the four guesses for each of bear, base and bull.
        """;

    private const string Review = """
        This is a Review. The user has entered their own assumptions, given below; null is a field
        they left blank. For each figure:
        - if theirs is reasonable, say so plainly, set verdict to "agrees" and give their figure back
          as value;
        - if you disagree, set verdict to "disagrees", give the figure you would use and explain the
          difference;
        - if they left it blank, set verdict to "fillsBlank" and propose one.
        Agreement should be as visible as disagreement. Do not disagree for the sake of it.
        """;

    /// <summary>Compass's figures for the Company, as the user message: nothing the user typed but their figures.</summary>
    public static string Figures(AiModelRequest request, TimeProvider clock)
    {
        var figures = new JsonObject
        {
            ["today"] = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime).ToString("yyyy-MM-dd"),
            ["company"] = new JsonObject { ["ticker"] = request.Ticker, ["name"] = request.CompanyName, ["cik"] = request.Cik },
            ["baseFacts"] = JsonSerializer.SerializeToNode(request.BaseFacts, Json),
            ["filedHistory"] = JsonSerializer.SerializeToNode(request.History, Json),
            ["horizonYears"] = JsonSerializer.SerializeToNode(request.Horizons, Json),
        };
        if (request.Assumptions is { } assumptions) figures["userAssumptions"] = JsonSerializer.SerializeToNode(assumptions, Json);
        return $"Compass's figures for the company, as JSON (raw values, decimals for rates):\n\n{figures.ToJsonString(Json)}";
    }

    /// <summary>
    /// The answer's shape: the summary first, so it can be read out as it streams, then a flat
    /// list of figures. A schema nesting twelve figures was refused as too large, so "all twelve,
    /// none twice" is Compass's check, not the schema's (ADR 0012).
    /// </summary>
    public static Dictionary<string, JsonElement> Schema(AiRequestKind kind)
    {
        var figure = new JsonObject();
        var required = new JsonArray();
        void Add(string name, JsonNode schema)
        {
            figure[name] = schema;
            required.Add(name);
        }

        Add("scenario", Enum([.. Scenario.Names]));
        Add("guess", Enum([.. AiAnswer.Guesses]));
        if (kind == AiRequestKind.Review) Add("verdict", Enum(AiAnswer.Agrees, AiAnswer.Disagrees, AiAnswer.FillsBlank));
        Add("value", new JsonObject
        {
            ["type"] = "number",
            ["description"] = "A decimal for a rate or margin (0.10 means 10%); the multiple itself for exitMultiple (22.5).",
        });
        Add("multipleKind", new JsonObject
        {
            ["anyOf"] = new JsonArray(Enum(Scenario.Pe, Scenario.Ps), new JsonObject { ["type"] = "null" }),
            ["description"] = "pe or ps on exitMultiple; null on every other guess.",
        });
        Add("rationale", new JsonObject { ["type"] = "string" });
        Add("basis", Enum([.. AiAnswer.Bases]));
        Add("sources", new JsonObject
        {
            ["type"] = "array",
            ["items"] = new JsonObject { ["type"] = "string" },
            ["description"] = "URLs from your search results. Empty unless the basis is sourced.",
        });

        var schema = new JsonObject
        {
            ["type"] = "object",
            ["properties"] = new JsonObject
            {
                ["summary"] = new JsonObject { ["type"] = "string" },
                ["figures"] = new JsonObject
                {
                    ["type"] = "array",
                    ["description"] = "Exactly twelve: each of the four guesses for each of bear, base and bull.",
                    ["items"] = new JsonObject
                    {
                        ["type"] = "object",
                        ["properties"] = figure,
                        ["required"] = required,
                        ["additionalProperties"] = false,
                    },
                },
            },
            ["required"] = new JsonArray("summary", "figures"),
            ["additionalProperties"] = false,
        };
        return JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(schema.ToJsonString())!;
    }

    private static JsonObject Enum(params string[] values) =>
        new() { ["type"] = "string", ["enum"] = new JsonArray([.. values.Select(v => (JsonNode)v)]) };
}
