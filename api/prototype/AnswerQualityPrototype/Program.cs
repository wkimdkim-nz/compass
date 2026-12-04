// PROTOTYPE (issue #124, ADR 0012). Throwaway code that answers a question; not production.
//
// Question: is an AI Suggestion / Review affordable, fast enough and well enough sourced to build?
// Per request it measures cost, time to first byte, the longest silence in the stream (CloudFront
// allows 30 s), how many searches ran and on which domains, and whether the structured figures
// come back complete, inside what the calculator accepts, and resting on links the search
// actually returned. It tries both ways of getting structured figures beside the prose:
//   tool   - prose streams as text, then the model calls a strict `propose_figures` tool
//   format - the whole answer is one JSON document (output_config.format), prose as a field in it
//
// Run from the repository root (needs ANTHROPIC_API_KEY; each request costs real money):
//   dotnet run --project api/prototype/AnswerQualityPrototype                  the standard matrix, 5 requests
//   dotnet run --project api/prototype/AnswerQualityPrototype -- --dry-run     no model call: print the prompt
//   dotnet run --project api/prototype/AnswerQualityPrototype -- NVDA --kind review --structure tool --effort low --max-searches 3 --search basic
//
// The company figures come from Compass's own ticker lookup (EDGAR and Finnhub through the API's
// user secrets), so the prompt carries exactly what the real feature would send.

using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Anthropic;
using Anthropic.Exceptions;
using Anthropic.Models.Messages;
using Compass.Api.MarketData;
using Compass.Api.Projections;
using Compass.Api.Tickers;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

// ---- settings -------------------------------------------------------------------------------

const string ModelId = "claude-opus-5-5";
// US$ per million tokens, and per web search. The search price is from memory: check it against
// the pricing page before trusting the cost column.
const double InputPerMTok = 4.00, OutputPerMTok = 20.00, CacheReadPerMTok = 0.20, PerSearch = 0.01;
const int DailyLimit = 10;
const double MonthlyBudget = 20.00;
const double CloudFrontSilenceLimitSeconds = 30;

// FINDING (run of 2026-12-04): reuters.com and apnews.com cannot be on the allow-list. Both block
// Anthropic's crawler, and the API refuses the whole request with a 400 when either is listed.
// Override with --allow a.com,b.com to try other outlets.
string[] defaultAllowList = ["sec.gov", "cnbc.com", "fool.com"];

var flags = new Dictionary<string, string>();
var tickers = new List<string>();
for (var i = 0; i < args.Length; i++)
{
    if (args[i] == "--dry-run") flags["dry-run"] = "true";
    else if (args[i].StartsWith("--")) flags[args[i][2..]] = args[++i];
    else tickers.Add(args[i].ToUpperInvariant());
}
// A large cap, a small cap and a loss-maker.
if (tickers.Count == 0) tickers = ["MSFT", "YELP", "RIVN"];

var allowList = flags.TryGetValue("allow", out var allowed) ? allowed.Split(',', StringSplitOptions.TrimEntries) : defaultAllowList;
var searchTool = flags.GetValueOrDefault("search", "dynamic");
var dryRun = flags.ContainsKey("dry-run");
var effort = flags.GetValueOrDefault("effort", "medium");
var maxSearches = int.Parse(flags.GetValueOrDefault("max-searches", "5"));

var plan = new List<(string Ticker, string Kind, string Structure)>();
if (flags.ContainsKey("kind") || flags.ContainsKey("structure"))
{
    foreach (var t in tickers)
        plan.Add((t, flags.GetValueOrDefault("kind", "suggestion"), flags.GetValueOrDefault("structure", "tool")));
}
else
{
    foreach (var t in tickers) plan.Add((t, "suggestion", "tool"));
    plan.Add((tickers[0], "review", "tool"));
    plan.Add((tickers[0], "suggestion", "format"));
}

// ---- Compass's own lookup, without the web host or the database --------------------------------

var builder = Host.CreateApplicationBuilder();
builder.Configuration.AddUserSecrets("compass-api");
builder.Logging.SetMinimumLevel(LogLevel.Warning);
var providers = new MarketDataProviders(
    QuoteSourceIsStub: string.IsNullOrWhiteSpace(builder.Configuration[FinnhubOptions.ApiKeySetting]),
    FundamentalsSourceIsStub: string.IsNullOrWhiteSpace(builder.Configuration[EdgarOptions.ContactEmailSetting]));
builder.Services.Configure<FinnhubOptions>(builder.Configuration.GetSection(FinnhubOptions.SectionName));
builder.Services.Configure<EdgarOptions>(builder.Configuration.GetSection(EdgarOptions.SectionName));
builder.Services.AddEdgarClient();
builder.Services.AddMarketDataPorts(providers);
builder.Services.AddScoped<TickerLookup>();
using var host = builder.Build();
if (providers.FundamentalsSourceIsStub || providers.QuoteSourceIsStub)
{
    Console.WriteLine("WARNING: a market-data port is a stub (user secret missing); the figures below are not real.");
}

var web = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
var companies = new Dictionary<string, TickerResponse>();
using (var scope = host.Services.CreateScope())
{
    var lookup = scope.ServiceProvider.GetRequiredService<TickerLookup>();
    foreach (var ticker in plan.Select(p => p.Ticker).Distinct())
    {
        switch (await lookup.LookUpAsync(ticker, CancellationToken.None))
        {
            case TickerLookupResult.Found found:
                companies[ticker] = found.Response;
                break;
            case TickerLookupResult.Failed failed:
                Console.WriteLine($"{ticker}: not eligible, as the feature would refuse it too. {failed.Reason}");
                break;
        }
    }
}

// ---- the fixed prompt ----------------------------------------------------------------------

const string SystemPrompt = """
    You are helping a beginner investor who is using Compass, a stock-projection calculator. Compass
    is a teaching tool: it shows a range of outcomes, never a prediction, and nothing you write is
    investment advice.

    How Compass projects a share price. For each of three Scenarios (bear, base, bull) the user makes
    four guesses about one company over a Horizon of whole years:
    - growthRate: revenue growth per year. Future revenue = TTM revenue x (1 + growthRate)^Horizon.
    - futureNetMargin: net income as a share of revenue at the end of the Horizon. Ignored when the
      exit multiple is a P/S.
    - exitMultiple: the multiple the market pays at the end of the Horizon, with its kind: "pe"
      (price to earnings) or "ps" (price to sales). Use "ps" where earnings at the end of the Horizon
      would not be a sound base for a P/E.
    - dilutionRate: growth per year in the diluted share count. Negative for a company buying back
      shares.
    All rates and margins are decimals: 0.10 means 10%.

    Your job is to propose those four guesses for bear, base and bull, each with a Rationale. The
    Rationale is what the user learns from, so it matters more than the figure:
    - Write it for someone who does not know why a fast grower earns a higher multiple than a slow
      one. Two to four plain sentences. No jargon without saying what it means.
    - Relate the figure to the company's own filed history that Compass gives you, so the user sees
      how far it departs from the past.
    - For the exit multiple, tie it to the growth and margin you proposed for the same Scenario.
    - Bear, base and bull should be a real range: say what would have to happen for each.

    Sources. You can search the web, restricted to sec.gov (where earnings releases are filed as 8-K
    exhibits), a few established news outlets, and The Motley Fool for earnings-call transcripts.
    Look for the latest earnings release and, where one exists, the latest call transcript, since
    Compass's figures stop at the last period filed. Summarise what you read in your own words and
    link it; do not reproduce passages.
    - Every source you give must be a URL that appeared in your search results in this conversation.
      Never write a URL from memory.
    - Where a figure rests on your general knowledge and not on something you found, say so in the
      Rationale, say it may be out of date, mark its basis as general_knowledge and give no sources.
      An honest "no source found" is far better than an unsourced claim dressed as a sourced one.

    Never propose or restate the company's Base Facts (price, revenue, shares) as your own, and
    never change the Horizon: the user set it.
    """;

const string ToolModeInstruction = """
    How to answer. First write a short explanation for the user in plain prose, about 150 to 250
    words with no headings or lists: what you found about the company recently and the thinking
    behind your range. This is shown to the user as you write it. Then call the propose_figures
    tool exactly once with the figures, and write nothing after it.
    """;

const string FormatModeInstruction = """
    How to answer. Your whole answer is one JSON document. Its summary field is a short explanation
    for the user in plain prose, about 150 to 250 words with no headings or lists: what you found
    about the company recently and the thinking behind your range.
    """;

const string ReviewInstruction = """
    This is a Review. The user has entered their own assumptions, given below. For each figure:
    - if theirs is reasonable, say so plainly, set verdict to "agree" and give their figure back as
      value;
    - if you disagree, set verdict to "disagree", give the figure you would use and explain the
      difference;
    - if they left it blank (null), set verdict to "was_blank" and propose one.
    Agreement should be as visible as disagreement. Do not disagree for the sake of it.
    """;

// ---- the answer's shape, used by both structures ---------------------------------------------

// FINDING (run of 2026-12-04): the first shape, bear/base/bull each holding four figure objects,
// was refused by the API in both structures: "The compiled grammar is too large". Twelve copies
// of the figure object is more than constrained decoding will compile. So the answer is a flat
// list of one small figure object, and "all twelve present, none twice" is checked on Compass's
// side, not by the schema.
static JsonObject AnswerSchema(bool review, bool withSummary)
{
    var figure = new JsonObject();
    var figureRequired = new JsonArray();
    void Add(string name, JsonNode schema) { figure[name] = schema; figureRequired.Add(name); }

    Add("scenario", new JsonObject { ["type"] = "string", ["enum"] = new JsonArray("bear", "base", "bull") });
    Add("guess", new JsonObject { ["type"] = "string", ["enum"] = new JsonArray("growthRate", "futureNetMargin", "exitMultiple", "dilutionRate") });
    if (review) Add("verdict", new JsonObject { ["type"] = "string", ["enum"] = new JsonArray("agree", "disagree", "was_blank") });
    Add("value", new JsonObject { ["type"] = "number", ["description"] = "A decimal for a rate or margin (0.10 means 10%); the multiple itself for exitMultiple (e.g. 22.5)." });
    Add("multipleKind", new JsonObject { ["type"] = "string", ["enum"] = new JsonArray("pe", "ps", "none"), ["description"] = "pe or ps for exitMultiple; none for the other guesses." });
    Add("rationale", new JsonObject { ["type"] = "string" });
    Add("basis", new JsonObject { ["type"] = "string", ["enum"] = new JsonArray("sourced", "general_knowledge") });
    Add("sources", new JsonObject { ["type"] = "array", ["items"] = new JsonObject { ["type"] = "string" }, ["description"] = "URLs from your search results. Empty when the basis is general_knowledge." });

    var properties = new JsonObject();
    var required = new JsonArray();
    if (withSummary) { properties["summary"] = new JsonObject { ["type"] = "string" }; required.Add("summary"); }
    properties["figures"] = new JsonObject
    {
        ["type"] = "array",
        ["description"] = "Exactly twelve: each of the four guesses for each of bear, base and bull.",
        ["items"] = new JsonObject { ["type"] = "object", ["properties"] = figure, ["required"] = figureRequired, ["additionalProperties"] = false },
    };
    required.Add("figures");
    return new JsonObject { ["type"] = "object", ["properties"] = properties, ["required"] = required, ["additionalProperties"] = false };
}

static Dictionary<string, JsonElement> AsRaw(JsonObject schema) =>
    JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(schema.ToJsonString())!;

// ---- one request ---------------------------------------------------------------------------

AnthropicClient client = new();
Directory.CreateDirectory(Path.Combine(AppContext.BaseDirectory, "../../../runs"));
var runs = new List<JsonObject>();

foreach (var (ticker, kind, structure) in plan)
{
    if (!companies.TryGetValue(ticker, out var company)) continue;
    var review = kind == "review";

    // What Compass sends: its own figures and the Horizon of each Scenario. No seeded guesses for a
    // Suggestion, so that it does not lean on the figures it is there to supply (ADR 0012).
    var horizons = company.Scenarios.Count > 0
        ? company.Scenarios.ToDictionary(s => s.Name, s => s.Horizon)
        : new Dictionary<string, int> { ["bear"] = 5, ["base"] = 5, ["bull"] = 5 };
    var request = new JsonObject
    {
        ["today"] = DateOnly.FromDateTime(DateTime.UtcNow).ToString("yyyy-MM-dd"),
        ["company"] = new JsonObject { ["ticker"] = company.Ticker, ["name"] = company.CompanyName, ["cik"] = company.Cik },
        ["baseFacts"] = JsonSerializer.SerializeToNode(company.BaseFacts, web),
        ["filedHistory"] = JsonSerializer.SerializeToNode(company.History, web),
        ["horizonYears"] = JsonSerializer.SerializeToNode(horizons, web),
    };
    if (review) request["userAssumptions"] = SampleUserAssumptions(company);

    var system = SystemPrompt + "\n\n" + (structure == "tool" ? ToolModeInstruction : FormatModeInstruction)
        + (review ? "\n\n" + ReviewInstruction : "");
    var userMessage = $"Compass's figures for the company, as JSON (raw values, decimals for rates):\n\n{request.ToJsonString(web)}";
    var schema = AnswerSchema(review, withSummary: structure == "format");

    Console.WriteLine($"\n================ {ticker} · {kind} · {structure} · effort {effort} · up to {maxSearches} searches ({searchTool}) ================");
    if (dryRun)
    {
        Console.WriteLine($"--- system ---\n{system}\n--- user ---\n{userMessage}\n--- schema ---\n{schema.ToJsonString(web)}");
        continue;
    }

    List<ToolUnion> tools =
    [
        // FINDING (runs of 2026-12-04): with the 20260209 tool the model searches by writing code, and in
        // every run its first batch misread the result type and was repeated. With a cap of 2 the
        // repeat used the cap up and the answer came back unsourced, at US$0.19. --search basic
        // tries the older tool, where a search is a plain tool call with no code in between.
        searchTool == "basic"
            ? new ToolUnion(new WebSearchTool20250305 { AllowedDomains = [.. allowList], MaxUses = maxSearches })
            : new ToolUnion(new WebSearchTool20260209 { AllowedDomains = [.. allowList], MaxUses = maxSearches }),
    ];
    if (structure == "tool")
    {
        tools.Add(new Tool
        {
            Name = "propose_figures",
            Description = "Hand Compass the proposed figures for bear, base and bull, all twelve in one call, each with its Rationale and sources. Call once, after the prose.",
            InputSchema = InputSchema.FromRawUnchecked(AsRaw(schema)),
            Strict = true,
        });
    }

    var parameters = new MessageCreateParams
    {
        Model = ModelId,
        MaxTokens = 32000,
        System = system,
        Thinking = new ThinkingConfigAdaptive(),
        OutputConfig = new OutputConfig
        {
            Effort = effort switch { "low" => Effort.Low, "high" => Effort.High, _ => Effort.Medium },
            Format = structure == "format" ? new JsonOutputFormat { Schema = AsRaw(schema) } : null,
        },
        Tools = tools,
        Messages = [new UserMessageParam { Content = userMessage }],
    };

    var run = new JsonObject
    {
        ["ticker"] = ticker, ["kind"] = kind, ["structure"] = structure, ["effort"] = effort, ["maxSearches"] = maxSearches, ["searchTool"] = searchTool,
        ["model"] = ModelId, ["startedUtc"] = DateTime.UtcNow.ToString("O"),
    };
    runs.Add(run);

    // Per content block, what it is and the text or JSON accumulated for it.
    var blockKinds = new Dictionary<long, string>();
    var blockText = new Dictionary<long, StringBuilder>();
    var searchQueries = new List<string>();
    var searchResults = new List<(string Url, string Title, string? PageAge)>();
    var searchErrors = new List<string>();
    var citations = new List<(string Url, string Title)>();
    long inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, searchRequests = 0;
    string stopReason = "(stream ended without one)";
    string? refusal = null;

    var clock = Stopwatch.StartNew();
    double? firstByte = null, firstText = null;
    double lastEvent = 0, longestSilence = 0;
    var longestSilenceBefore = "";

    try
    {
        await foreach (var streamEvent in client.Messages.CreateStreaming(parameters))
        {
            var now = clock.Elapsed.TotalSeconds;
            firstByte ??= now;
            var what = "event";

            if (streamEvent.TryPickStart(out var start))
            {
                inputTokens = start.Message.Usage.InputTokens;
                cacheReadTokens = start.Message.Usage.CacheReadInputTokens ?? 0;
                what = "message start";
            }
            else if (streamEvent.TryPickContentBlockStart(out var blockStart))
            {
                var block = blockStart.ContentBlock;
                blockText[blockStart.Index] = new StringBuilder();
                if (block.TryPickText(out _)) blockKinds[blockStart.Index] = "text";
                else if (block.TryPickThinking(out _)) blockKinds[blockStart.Index] = "thinking";
                else if (block.TryPickToolUse(out var toolUse)) blockKinds[blockStart.Index] = $"tool:{toolUse.Name}";
                else if (block.TryPickServerToolUse(out _)) blockKinds[blockStart.Index] = "search query";
                else if (block.TryPickWebSearchToolResult(out var result))
                {
                    blockKinds[blockStart.Index] = "search result";
                    if (result.Content.TryPickWebSearchResultBlocks(out var found))
                    {
                        searchResults.AddRange(found.Select(r => (r.Url, r.Title, r.PageAge)));
                    }
                    else if (result.Content.TryPickError(out var error))
                    {
                        searchErrors.Add($"{error.ErrorCode}");
                    }
                }
                else blockKinds[blockStart.Index] = "other";
                what = $"{blockKinds[blockStart.Index]} start";
                Console.Write($"\n[{now,6:F1}s {blockKinds[blockStart.Index]}] ");
            }
            else if (streamEvent.TryPickContentBlockDelta(out var blockDelta))
            {
                what = $"{blockKinds.GetValueOrDefault(blockDelta.Index, "?")} delta";
                if (blockDelta.Delta.TryPickText(out var text))
                {
                    firstText ??= now;
                    blockText[blockDelta.Index].Append(text.Text);
                    Console.Write(text.Text);
                }
                else if (blockDelta.Delta.TryPickInputJson(out var json))
                {
                    blockText[blockDelta.Index].Append(json.PartialJson);
                }
                else if (blockDelta.Delta.TryPickCitations(out var cited)
                    && cited.Citation.TryPickCitationsWebSearchResultLocation(out var location))
                {
                    citations.Add((location.Url, location.Title ?? ""));
                }
            }
            else if (streamEvent.TryPickContentBlockStop(out var blockStop))
            {
                if (blockKinds.GetValueOrDefault(blockStop.Index) == "search query")
                {
                    searchQueries.Add(blockText[blockStop.Index].ToString());
                    Console.Write(blockText[blockStop.Index]);
                }
            }
            else if (streamEvent.TryPickDelta(out var messageDelta))
            {
                stopReason = $"{messageDelta.Delta.StopReason}";
                if (messageDelta.Delta.StopDetails is { } details) refusal = $"{details.Category}: {details.Explanation}";
                outputTokens = messageDelta.Usage.OutputTokens;
                inputTokens = messageDelta.Usage.InputTokens ?? inputTokens;
                cacheReadTokens = messageDelta.Usage.CacheReadInputTokens ?? cacheReadTokens;
                searchRequests = messageDelta.Usage.ServerToolUse?.WebSearchRequests ?? searchRequests;
                what = "message delta";
            }

            if (now - lastEvent > longestSilence) { longestSilence = now - lastEvent; longestSilenceBefore = what; }
            lastEvent = now;
        }
    }
    catch (Exception failure) when (failure is AnthropicApiException or HttpRequestException or InvalidOperationException)
    {
        // Reported, not retried: a 400 here is itself a finding (e.g. the format structure refused beside web search).
        run["apiError"] = failure.Message;
        Console.WriteLine($"\nAPI ERROR: {failure.Message}");
    }
    var total = clock.Elapsed.TotalSeconds;
    Console.WriteLine();

    // ---- the figures, and Compass's side of the check ----

    var prose = string.Concat(blockKinds.Where(b => b.Value == "text").OrderBy(b => b.Key).Select(b => blockText[b.Key].ToString()));
    var figuresJson = structure == "tool"
        ? blockKinds.Where(b => b.Value == "tool:propose_figures").Select(b => blockText[b.Key].ToString()).LastOrDefault()
        : prose;
    JsonNode? figures = null;
    var problems = new List<string>();
    try { figures = figuresJson is { Length: > 0 } ? JsonNode.Parse(figuresJson) : null; }
    catch (JsonException) { problems.Add("the structured figures are not valid JSON"); }
    if (figures is null && problems.Count == 0) problems.Add("no structured figures arrived");

    // The flat list, regrouped as scenario -> guess -> figure for the checks below and for the saved run.
    if (figures is not null)
    {
        var titles = searchResults.GroupBy(r => Normalise(r.Url)).ToDictionary(g => g.Key, g => g.First().Title);
        var grouped = new JsonObject();
        if (figures["summary"] is { } summary) grouped["summary"] = summary.DeepClone();
        foreach (var item in figures["figures"]?.AsArray() ?? [])
        {
            var scenarioName = item?["scenario"]?.GetValue<string>() ?? "?";
            var guess = item?["guess"]?.GetValue<string>() ?? "?";
            if (grouped[scenarioName] is not JsonObject scenario) grouped[scenarioName] = scenario = new JsonObject();
            if (scenario.ContainsKey(guess)) { problems.Add($"{scenarioName}.{guess}: given twice"); continue; }
            var figure = new JsonObject
            {
                ["value"] = item!["value"]?.DeepClone(),
                ["rationale"] = item["rationale"]?.DeepClone(),
                ["basis"] = item["basis"]?.DeepClone(),
                ["sources"] = new JsonArray([.. (item["sources"]?.AsArray() ?? []).Select(u => (JsonNode)new JsonObject
                {
                    ["url"] = u?.GetValue<string>(),
                    ["title"] = titles.GetValueOrDefault(Normalise(u?.GetValue<string>() ?? ""), ""),
                })]),
            };
            if (item["verdict"] is { } verdict) figure["verdict"] = verdict.DeepClone();
            if (guess == "exitMultiple")
            {
                var multipleKind = item["multipleKind"]?.GetValue<string>();
                figure["kind"] = multipleKind;
                if (multipleKind is not ("pe" or "ps")) problems.Add($"{scenarioName}.exitMultiple: no pe or ps kind");
            }
            scenario[guess] = figure;
        }
        figures = grouped;
    }

    var returnedUrls = searchResults.Select(r => Normalise(r.Url)).ToHashSet();
    var figureCount = 0;
    var sourcedCount = 0;
    if (figures is not null)
    {
        foreach (var scenarioName in new[] { "bear", "base", "bull" })
        {
            if (figures[scenarioName] is not JsonObject scenario) { problems.Add($"{scenarioName}: missing"); continue; }
            foreach (var field in new[] { "growthRate", "futureNetMargin", "exitMultiple", "dilutionRate" })
            {
                var at = $"{scenarioName}.{field}";
                if (scenario[field] is not JsonObject figure) { problems.Add($"{at}: missing"); continue; }
                figureCount++;
                if (string.IsNullOrWhiteSpace(figure["rationale"]?.GetValue<string>())) problems.Add($"{at}: no Rationale");
                var sources = figure["sources"]?.AsArray() ?? [];
                var basis = figure["basis"]?.GetValue<string>();
                if (basis == "sourced" && sources.Count == 0) problems.Add($"{at}: marked sourced with no source");
                if (sources.Count > 0) sourcedCount++;
                foreach (var source in sources)
                {
                    var url = source?["url"]?.GetValue<string>() ?? "";
                    if (!returnedUrls.Contains(Normalise(url))) problems.Add($"{at}: link not among the search results: {url}");
                    if (!allowList.Any(domain => HostOf(url) == domain || HostOf(url).EndsWith("." + domain))) problems.Add($"{at}: link outside the allow-list: {url}");
                }
            }

            // The real calculator is the bound: what it rejects, the form could not hold.
            if (company.BaseFacts.CurrentPrice is { } price && problems.All(p => !p.StartsWith(scenarioName)))
            {
                var multiple = scenario["exitMultiple"]!;
                var value = multiple["value"]!.GetValue<double>();
                var assumptions = new AssumptionSet(
                    scenario["growthRate"]!["value"]!.GetValue<double>(),
                    scenario["futureNetMargin"]!["value"]!.GetValue<double>(),
                    multiple["kind"]!.GetValue<string>() == "pe" ? new ExitMultiple.Pe(value) : new ExitMultiple.Ps(value),
                    scenario["dilutionRate"]!["value"]!.GetValue<double>(),
                    horizons.GetValueOrDefault(scenarioName, 5));
                switch (ProjectionCalculator.Calculate(new BaseFacts(price, company.BaseFacts.TtmRevenue, company.BaseFacts.DilutedShares), assumptions))
                {
                    case ProjectionResult.Computed computed:
                        scenario["_compassOutputs"] = new JsonObject
                        {
                            ["futurePrice"] = Math.Round(computed.Outputs.FuturePrice, 2),
                            ["x"] = Math.Round(computed.Outputs.X, 2),
                            ["cagr"] = Math.Round(computed.Outputs.Cagr, 4),
                        };
                        break;
                    case ProjectionResult.Rejected rejected:
                        problems.Add($"{scenarioName}: the calculator rejects it ({rejected.Reason})");
                        break;
                }
            }
        }
    }

    // Complete and in bounds is not enough: an answer that found nothing is not what was paid for.
    if (figureCount > 0 && sourcedCount == 0) problems.Add("no figure has a source: the answer rests on general knowledge alone");

    var cost = inputTokens * InputPerMTok / 1e6 + outputTokens * OutputPerMTok / 1e6
        + cacheReadTokens * CacheReadPerMTok / 1e6 + searchRequests * PerSearch;
    var domains = searchResults.GroupBy(r => HostOf(r.Url)).OrderByDescending(g => g.Count())
        .ToDictionary(g => g.Key, g => g.Count());

    run["stopReason"] = stopReason;
    run["refusal"] = refusal;
    run["seconds"] = new JsonObject
    {
        ["firstByte"] = Round(firstByte), ["firstProse"] = Round(firstText), ["total"] = Round(total),
        ["longestSilence"] = Round(longestSilence), ["longestSilenceBefore"] = longestSilenceBefore,
    };
    run["usage"] = new JsonObject
    {
        ["inputTokens"] = inputTokens, ["outputTokens"] = outputTokens, ["cacheReadTokens"] = cacheReadTokens,
        ["webSearchRequests"] = searchRequests, ["costUsd"] = Math.Round(cost, 4),
    };
    run["search"] = new JsonObject
    {
        ["queries"] = new JsonArray([.. searchQueries.Select(q => (JsonNode)q)]),
        ["errors"] = new JsonArray([.. searchErrors.Select(e => (JsonNode)e)]),
        ["resultsByDomain"] = JsonSerializer.SerializeToNode(domains),
        ["results"] = new JsonArray([.. searchResults.Select(r => (JsonNode)new JsonObject { ["url"] = r.Url, ["title"] = r.Title, ["pageAge"] = r.PageAge })]),
        ["citationsInProse"] = new JsonArray([.. citations.Select(c => (JsonNode)new JsonObject { ["url"] = c.Url, ["title"] = c.Title })]),
    };
    run["check"] = new JsonObject
    {
        ["figures"] = figureCount, ["figuresWithASource"] = sourcedCount,
        ["problems"] = new JsonArray([.. problems.Select(p => (JsonNode)p)]),
    };
    run["prose"] = structure == "tool" ? prose : figures?["summary"]?.GetValue<string>();
    run["figures"] = figures;
    run["sent"] = request;

    var file = Path.Combine(AppContext.BaseDirectory, "../../../runs", $"{DateTime.UtcNow:yyyyMMdd-HHmmss}-{ticker}-{kind}-{structure}-{effort}-{searchTool}.json");
    File.WriteAllText(file, run.ToJsonString(web));

    Console.WriteLine($"""
        --- {ticker} · {kind} · {structure} ---
        stop reason      {stopReason}{(refusal is null ? "" : $"  ({refusal})")}
        first byte       {firstByte:F1}s   first prose {firstText:F1}s   total {total:F1}s
        longest silence  {longestSilence:F1}s before a {longestSilenceBefore}{(longestSilence >= CloudFrontSilenceLimitSeconds ? "   <-- OVER CloudFront's 30 s" : "")}
        tokens           {inputTokens:N0} in, {outputTokens:N0} out, {searchRequests} searches  ->  US${cost:F3}
        search results   {string.Join(", ", domains.Select(d => $"{d.Key} x{d.Value}"))}{(searchErrors.Count > 0 ? $"   errors: {string.Join(", ", searchErrors)}" : "")}
        figures          {figureCount} of 12, {sourcedCount} with a source, {citations.Count} citations in the prose
        problems         {(problems.Count == 0 ? "none" : "\n  - " + string.Join("\n  - ", problems))}
        saved            {Path.GetFullPath(file)}
        """);
}

// ---- what it adds up to ----------------------------------------------------------------------

// A request the API refused cost nothing and measured nothing, so it stays out of the averages.
var measured = runs.Where(r => r["usage"] is not null && r["apiError"] is null).ToList();
if (measured.Count < runs.Count) Console.WriteLine($"\n{runs.Count - measured.Count} of {runs.Count} requests failed before an answer and are left out of the summary.");
if (measured.Count > 0)
{
    Console.WriteLine("\n================ summary ================");
    Console.WriteLine($"{"run",-28}{"cost",8}{"first byte",12}{"silence",10}{"total",8}{"searches",10}{"problems",10}");
    foreach (var r in measured)
    {
        Console.WriteLine(
            $"{$"{r["ticker"]} {r["kind"]} {r["structure"]}",-28}" +
            $"{r["usage"]!["costUsd"]!.GetValue<double>(),8:F3}{r["seconds"]!["firstByte"]?.GetValue<double>(),11:F1}s" +
            $"{r["seconds"]!["longestSilence"]!.GetValue<double>(),9:F1}s{r["seconds"]!["total"]!.GetValue<double>(),7:F1}s" +
            $"{r["usage"]!["webSearchRequests"]!.GetValue<long>(),10}{r["check"]!["problems"]!.AsArray().Count,10}");
    }
    var costs = measured.Select(r => r["usage"]!["costUsd"]!.GetValue<double>()).ToList();
    var mean = costs.Average();
    Console.WriteLine($"""

        mean US${mean:F3} a request, worst US${costs.Max():F3}
        US${MonthlyBudget:F0} a month buys about {MonthlyBudget / mean:F0} requests at the mean
        one user at {DailyLimit} a day for 30 days costs about US${mean * DailyLimit * 30:F0}
        the budget covers about {MonthlyBudget / (mean * DailyLimit):F1} user-days at the full daily limit
        (the web search price in this file is from memory: check it)
        """);
}

// ---- helpers -------------------------------------------------------------------------------

static double? Round(double? seconds) => seconds is { } s ? Math.Round(s, 1) : null;

static string Normalise(string url) => url.Trim().TrimEnd('/').ToLowerInvariant();

static string HostOf(string url) =>
    Uri.TryCreate(url, UriKind.Absolute, out var uri) ? uri.Host.ToLowerInvariant().Replace("www.", "") : "(not a url)";

// What a beginner's half-finished form might hold, built from Compass's seeded defaults so that a
// Review has all three verdicts to give: bear as seeded, base with the growth doubled, bull with
// the margin and the multiple left blank.
static JsonNode SampleUserAssumptions(TickerResponse company)
{
    var assumptions = new JsonObject();
    foreach (var seeded in company.Scenarios)
    {
        assumptions[seeded.Name] = new JsonObject
        {
            ["growthRate"] = seeded.Name == "base" ? seeded.GrowthRate * 2 : seeded.GrowthRate,
            ["futureNetMargin"] = seeded.Name == "bull" ? null : seeded.FutureNetMargin,
            ["exitMultiple"] = new JsonObject
            {
                ["kind"] = seeded.ExitMultiple.Kind,
                ["value"] = seeded.Name == "bull" ? null : seeded.ExitMultiple.Value,
            },
            ["dilutionRate"] = seeded.DilutionRate,
        };
    }
    return assumptions;
}
