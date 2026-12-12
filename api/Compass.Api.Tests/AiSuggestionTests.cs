using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Compass.Api.Ai;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;

namespace Compass.Api.Tests;

/// <summary>
/// A Suggestion through the HTTP seam (ADR 0012), with a fake behind the AI model port answering
/// from a script: who may ask, what is counted, what the model is told, and what reaches the client.
/// </summary>
public class AiSuggestionTests(CompassApiFactory factory) : IClassFixture<CompassApiFactory>
{
    private static readonly object EveryHorizon = new { bear = 5, @base = 5, bull = 5 };

    [Fact]
    public async Task An_unauthenticated_request_is_a_401()
    {
        var response = await factory.CreateAnonymousClient().AskForSuggestion("AAPL", EveryHorizon);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task A_complete_answer_streams_its_summary_and_ends_in_the_proposal()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete(summary: "Apple grows \"steadily\".\nServices lead."));
        var client = await SignedInClient(model);

        var response = await client.AskForSuggestion("AAPL", EveryHorizon);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var events = await response.Events();
        Assert.Equal("Apple grows \"steadily\".\nServices lead.", Summary(events));
        Assert.True(events.Count(e => e.Type() == "summary") > 1, "The summary arrives in pieces, as the model writes it.");
        Assert.Single(events, e => e.Type() == "proposal");
        var proposal = events[^1];
        Assert.Equal("proposal", proposal.Type());
        var figures = proposal.GetProperty("figures").EnumerateArray().ToList();
        Assert.Equal(12, figures.Count);
        var bullMultiple = Assert.Single(figures, f => f.GetProperty("scenario").GetString() == "bull" && f.GetProperty("guess").GetString() == "exitMultiple");
        Assert.Equal(30, bullMultiple.GetProperty("value").GetDouble());
        Assert.Equal("pe", bullMultiple.GetProperty("multipleKind").GetString());
    }

    [Fact]
    public async Task The_stream_reports_its_steps_before_any_prose_and_nothing_of_the_search()
    {
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.Complete(), Searched));

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events();

        var steps = events.TakeWhile(e => e.Type() != "summary").ToList();
        Assert.All(steps, e => Assert.Equal("step", e.Type()));
        Assert.Equal(["filedFigures", "searching", "readingResults", "writing"], steps.Select(e => e.GetProperty("step").GetString()));
        Assert.All(steps, e => Assert.Equal(["type", "step"], e.EnumerateObject().Select(p => p.Name)));
        Assert.DoesNotContain(events.Skip(steps.Count), e => e.Type() == "step");
    }

    [Fact]
    public async Task A_model_silent_past_the_keep_alive_interval_still_has_bytes_reach_the_client_within_it()
    {
        var clock = new TimerWatchingClock(new FakeTimeProvider(DateTimeOffset.UtcNow));
        var model = new HeldAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model, s => s.UseClock(clock), keepAliveSeconds: 10);

        using var response = await client.SendAsync(SuggestionRequest("AAPL"), HttpCompletionOption.ResponseHeadersRead);
        using var stream = new StreamReader(await response.Content.ReadAsStreamAsync());
        Assert.Equal("step", (await NextEvent(stream)).Type());
        await model.Asked;

        for (var interval = 0; interval < 3; interval++)
        {
            var next = NextEvent(stream);
            // The bytes of the last write can arrive before the server notes when it wrote them; once
            // it is waiting out the next interval, it has, so the clock moves on only then.
            await clock.TimerStarted.WaitAsync(TimeSpan.FromSeconds(10));
            clock.Advance(TimeSpan.FromSeconds(10));
            Assert.Equal("keepAlive", (await next.WaitAsync(TimeSpan.FromSeconds(10))).Type());
        }

        model.Release();
        var rest = (await stream.ReadToEndAsync()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal("proposal", JsonSerializer.Deserialize<JsonElement>(rest[^1]).Type());
    }

    [Fact]
    public async Task A_keep_alive_interval_of_zero_still_lets_the_answer_through()
    {
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.Complete()), keepAliveSeconds: 0);

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events().WaitAsync(TimeSpan.FromSeconds(30));

        Assert.Equal("proposal", events[^1].Type());
    }

    [Fact]
    public async Task Writes_as_slow_as_the_keep_alive_interval_do_not_hold_back_an_answer_that_is_ready()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.Complete()), s => s.UseClock(clock), keepAliveSeconds: 10);
        // Every reading of the clock finds the interval gone, as it would if each write took that long.
        clock.AutoAdvanceAmount = TimeSpan.FromSeconds(10);

        var response = await client.AskForSuggestion("AAPL", EveryHorizon).WaitAsync(TimeSpan.FromSeconds(30));

        Assert.Equal("proposal", (await response.Events())[^1].Type());
    }

    [Fact]
    public async Task Leaving_mid_answer_cancels_the_model_call_and_logs_no_error()
    {
        var model = new HeldAiModel(ScriptedAnswer.Complete());
        var logs = new CapturedLogs();
        var client = await SignedInClient(model, s => s.AddSingleton<ILoggerProvider>(logs));
        logs.Errors.Clear();

        var response = await client.SendAsync(SuggestionRequest("AAPL"), HttpCompletionOption.ResponseHeadersRead);
        await model.Asked;

        response.Dispose();

        await model.Abandoned.WaitAsync(TimeSpan.FromSeconds(10));
        await Task.Delay(200);
        Assert.Empty(logs.Errors);
    }

    [Fact]
    public async Task With_no_claude_key_a_request_is_a_503_and_the_model_is_not_reached()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = factory
            .WithWebHostBuilder(builder => builder.ConfigureTestServices(s => s.AddSingleton<IAiModel>(model)))
            .CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var response = await client.AskForSuggestion("AAPL", EveryHorizon);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.Empty(model.Requests);
    }

    [Theory]
    [InlineData("NOSUCH", HttpStatusCode.NotFound)] // Unknown to the SEC.
    [InlineData("TSM", HttpStatusCode.UnprocessableEntity)] // A filer Compass cannot read.
    public async Task A_ticker_the_lookup_does_not_resolve_is_refused_as_the_lookup_refuses_it(string ticker, HttpStatusCode status)
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model);

        var response = await client.AskForSuggestion(ticker, EveryHorizon);

        Assert.Equal(status, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.Empty(model.Requests);
    }

    [Fact]
    public async Task A_request_is_still_answered_when_only_the_quote_failed()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model, s => s.UseQuote(new FailingQuote()));

        var response = await client.AskForSuggestion("AAPL", EveryHorizon);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("proposal", (await response.Events())[^1].Type());
    }

    [Fact]
    public async Task A_failed_answer_counts_and_a_refused_request_does_not()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete()) { FailAfter = 3 };
        var client = await SignedInClient(model);

        await client.AskForSuggestion("NOSUCH", EveryHorizon);
        Assert.Equal(10, await Remaining(client));

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events();
        Assert.Equal("failed", events[^1].Type());
        Assert.Equal(9, await Remaining(client));
    }

    public static TheoryData<string, IAiModel, string, bool> Failures => new()
    {
        { "failing as it is asked, before any answer exists", new UnaskableAiModel(), "error", false },
        { "failing before the model gave anything", new ScriptedAiModel(ScriptedAnswer.Complete()) { FailAfter = 0 }, "error", false },
        { "failing to close once the whole answer was given", new UnclosableAiModel(new ScriptedAiModel(ScriptedAnswer.Complete())), "error", true },
        { "failing partway through the summary", new ScriptedAiModel(ScriptedAnswer.Complete(summary: "Apple grows steadily, and more.")) { FailAfter = 4 }, "error", true },
        { "declining before it wrote anything", new ScriptedAiModel(ScriptedAnswer.Complete()) { DeclineAfter = 0 }, "declined", false },
        { "saying it cannot be reached right now, as when the month's limit is spent", new ScriptedAiModel(ScriptedAnswer.Complete()) { Unavailable = true }, "unavailable", false },
        { "declining partway through the summary", new ScriptedAiModel(ScriptedAnswer.Complete(summary: "Apple grows steadily, and more.")) { DeclineAfter = 4 }, "declined", true },
        { "declining, then failing to close", new UnclosableAiModel(new ScriptedAiModel(ScriptedAnswer.Complete()) { DeclineAfter = 0 }), "declined", false },
        { "saying it cannot be reached, then failing to close", new UnclosableAiModel(new ScriptedAiModel(ScriptedAnswer.Complete()) { Unavailable = true }), "unavailable", false },
    };

    [Theory]
    [MemberData(nameof(Failures))]
    public async Task A_model_that_fails_or_declines_ends_the_stream_in_a_failure_saying_which(
        string why, IAiModel model, string reason, bool prose)
    {
        var client = await SignedInClient(model);

        var response = await client.AskForSuggestion("AAPL", EveryHorizon);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var events = await response.Events();
        Assert.Equal("filedFigures", events[0].GetProperty("step").GetString());
        Assert.Equal(prose, events.Any(e => e.Type() == "summary"));
        Assert.DoesNotContain(events, e => e.Type() == "proposal");
        Assert.True(events[^1].Type() == "failed", $"A model {why} ends the stream in a failure.");
        Assert.Equal(reason, events[^1].GetProperty("reason").GetString());
        Assert.Equal(9, await Remaining(client));
    }

    [Fact]
    public async Task An_answer_that_fails_the_check_ends_in_a_failure_of_reason_error()
    {
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Skip(1))));

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events();

        Assert.Equal(("failed", "error"), (events[^1].Type(), events[^1].GetProperty("reason").GetString()));
    }

    [Fact]
    public async Task The_eleventh_request_of_a_day_is_a_429_with_the_reset_time_and_does_not_reach_the_model()
    {
        var clock = new ManualClock(new DateTimeOffset(2026, 12, 9, 15, 0, 0, TimeSpan.Zero));
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model, s => s.UseClock(clock));

        for (var i = 0; i < 10; i++) Assert.Equal(HttpStatusCode.OK, (await client.AskForSuggestion("AAPL", EveryHorizon)).StatusCode);
        var eleventh = await client.AskForSuggestion("AAPL", EveryHorizon);

        Assert.Equal(HttpStatusCode.TooManyRequests, eleventh.StatusCode);
        Assert.Equal(new DateTimeOffset(2026, 12, 10, 0, 0, 0, TimeSpan.Zero), (await eleventh.Body()).GetProperty("resetsAt").GetDateTimeOffset());
        Assert.Equal(10, model.Requests.Count);
        var availability = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();
        Assert.Equal(0, availability.GetProperty("remaining").GetInt32());
    }

    [Fact]
    public async Task Requests_made_at_once_never_take_more_than_the_limit()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model);

        var responses = await Task.WhenAll(Enumerable.Range(0, 14).Select(_ => client.AskForSuggestion("AAPL", EveryHorizon)));

        Assert.Equal(10, responses.Count(r => r.StatusCode == HttpStatusCode.OK));
        Assert.Equal(4, responses.Count(r => r.StatusCode == HttpStatusCode.TooManyRequests));
    }

    [Fact]
    public async Task The_count_starts_again_at_utc_midnight()
    {
        var clock = new ManualClock(new DateTimeOffset(2026, 12, 9, 23, 59, 0, TimeSpan.Zero));
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model, s => s.UseClock(clock));
        for (var i = 0; i < 10; i++) await client.AskForSuggestion("AAPL", EveryHorizon);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.AskForSuggestion("AAPL", EveryHorizon)).StatusCode);

        clock.Advance(TimeSpan.FromMinutes(1));

        Assert.Equal(HttpStatusCode.OK, (await client.AskForSuggestion("AAPL", EveryHorizon)).StatusCode);
        var availability = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();
        Assert.Equal(9, availability.GetProperty("remaining").GetInt32());
        Assert.Equal(new DateTimeOffset(2026, 12, 11, 0, 0, 0, TimeSpan.Zero), availability.GetProperty("resetsAt").GetDateTimeOffset());
    }

    [Fact]
    public async Task One_users_requests_do_not_count_against_another()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var alice = await SignedInClient(model);
        var bob = await SignedInClient(model);

        await alice.AskForSuggestion("AAPL", EveryHorizon);
        await alice.AskForSuggestion("AAPL", EveryHorizon);

        Assert.Equal((8, 10), (await Remaining(alice), await Remaining(bob)));
    }

    public static TheoryData<string, int, int, int> MissingHorizons => new()
    {
        // Sent as JSON: a Scenario left out or null has no Horizon.
        { """{ "bear": 3, "base": 7 }""", 3, 7, 7 },
        { """{ "bear": null, "base": 7, "bull": 10 }""", 7, 7, 10 },
        { """{ "bull": 4 }""", 4, 4, 4 },
        { """{ "bear": 6, "bull": 4 }""", 6, 6, 4 },
        { """{}""", 5, 5, 5 },
    };

    [Theory]
    [MemberData(nameof(MissingHorizons))]
    public async Task A_scenario_with_no_horizon_is_given_bases_else_the_first_present_else_five(string sent, int bear, int @base, int bull)
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model);

        var response = await client.AskForSuggestion("AAPL", sent);

        var told = Assert.Single(model.Requests).Horizons;
        Assert.Equal((bear, @base, bull), (told["bear"], told["base"], told["bull"]));
        var sentBack = (await response.Events())[^1].GetProperty("horizons");
        Assert.Equal((bear, @base, bull), (sentBack.GetProperty("bear").GetInt32(), sentBack.GetProperty("base").GetInt32(), sentBack.GetProperty("bull").GetInt32()));
    }

    public static TheoryData<string, string, string, string> HorizonSources => new()
    {
        // Sent as JSON: a Scenario left out or null has no Horizon.
        { """{ "bear": 3, "base": 7 }""", "own", "own", "base" },
        { """{ "bear": null, "base": 7, "bull": 10 }""", "base", "own", "own" },
        { """{ "bull": 4 }""", "bull", "bull", "own" },
        { """{ "bear": 6, "bull": 4 }""", "own", "bear", "own" },
        { """{}""", "default", "default", "default" },
    };

    [Theory]
    [MemberData(nameof(HorizonSources))]
    public async Task The_proposal_says_where_each_scenarios_horizon_came_from(string sent, string bear, string @base, string bull)
    {
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.Complete()));

        var response = await client.AskForSuggestion("AAPL", sent);

        var from = (await response.Events())[^1].GetProperty("horizonFrom");
        Assert.Equal((bear, @base, bull), (from.GetProperty("bear").GetString(), from.GetProperty("base").GetString(), from.GetProperty("bull").GetString()));
    }

    [Fact]
    public async Task The_model_is_told_the_company_and_nothing_that_identifies_the_caller()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = factory
            .WithWebHostBuilder(builder => builder
                .UseSetting(ClaudeOptions.ApiKeySetting, "not-a-real-key")
                .ConfigureTestServices(s => s.AddSingleton<IAiModel>(model)))
            .CreateBrowserLikeClient();
        var email = ApiClient.UniqueEmail();
        var me = await (await client.Register(email)).Body();

        await client.AskForSuggestion("AAPL", EveryHorizon);

        var told = Assert.Single(model.Requests);
        Assert.Equal(AiRequestKind.Suggestion, told.Kind);
        Assert.Equal(("AAPL", "Stub Profitable Inc."), (told.Ticker, told.CompanyName));
        Assert.NotEmpty(told.History);
        var everything = JsonSerializer.Serialize(told);
        // The seeded guesses are what a Suggestion is there to supply: it is not shown them.
        Assert.DoesNotContain("growthRate", everything, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(email, everything, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(me.GetProperty("id").GetString()!, everything, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("compass_auth", everything, StringComparison.OrdinalIgnoreCase);
    }

    private const string EarningsRelease = "https://www.sec.gov/Archives/edgar/data/320193/000032019326000005/a8-kex991.htm";
    private const string Transcript = "https://www.fool.com/earnings/call-transcripts/2026/10/30/apple-aapl-q4-2026-earnings-call-transcript/";

    private const string Elsewhere = "https://www.example.com/apple-results";
    private const string LookAlike = "https://www.sec.gov.example.com/Archives/a8-kex991.htm";
    private const string FoolOpinion = "https://www.fool.com/investing/2026/11/01/is-apple-stock-a-buy/";

    /// <summary>
    /// Every scripted search returned these. The first two are inside the allow-list; the rest
    /// are not, so a link to one fails on the allow-list alone.
    /// </summary>
    private static readonly string[] Searched = [EarningsRelease, Transcript, Elsewhere, LookAlike, FoolOpinion];

    private static string WithBaseGrowth(Func<ScriptedAnswer.Figure, ScriptedAnswer.Figure> change) =>
        ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Select(f => f is { Scenario: "base", Guess: "growthRate" } ? change(f) : f));

    public static TheoryData<string, string> RejectedAnswers => new()
    {
        { "with a blank Rationale", WithBaseGrowth(f => f with { Rationale = " " }) },
        { "with a Basis that is none of the three", WithBaseGrowth(f => f with { Basis = "confident" }) },
        { "with an exit multiple of no kind", ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Select(f => f.Guess == "exitMultiple" ? f with { MultipleKind = null } : f)) },
        { "with a kind on a figure that is not an exit multiple", WithBaseGrowth(f => f with { MultipleKind = "pe" }) },
        // Accept writes -99.96% as the page prints it, -100%, which the calculator rejects.
        { "with dilution in bounds only past the digits the page prints", ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Select(f => f is { Scenario: "base", Guess: "dilutionRate" } ? f with { Value = -0.9996 } : f)) },
        { "with a sourced figure that has no link", WithBaseGrowth(f => f with { Basis = "sourced" }) },
        { "with a figure from the filed figures that has a link", WithBaseGrowth(f => f with { Sources = [EarningsRelease] }) },
        { "with a figure from general knowledge that has a link", WithBaseGrowth(f => f with { Basis = "generalKnowledge", Sources = [EarningsRelease] }) },
        { "linking a site outside the allow-list", WithBaseGrowth(f => f.SourcedFrom(Elsewhere)) },
        { "linking a site that only looks like one on the allow-list", WithBaseGrowth(f => f.SourcedFrom(LookAlike)) },
        { "linking a Motley Fool page that is not a transcript", WithBaseGrowth(f => f.SourcedFrom(Transcript, FoolOpinion)) },
        { "linking a page the search did not return", WithBaseGrowth(f => f.SourcedFrom("https://www.sec.gov/Archives/edgar/data/320193/other.htm")) },
        { "missing a Scenario", ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Where(f => f.Scenario != "bull")) },
        { "missing one figure", ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Skip(1)) },
        {
            "giving a figure twice",
            ScriptedAnswer.With([.. ScriptedAnswer.TwelveFigures(), ScriptedAnswer.TwelveFigures()[1] with { Value = 0.3 }])
        },
        {
            "with growth below -100%",
            ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Select(f => f is { Scenario: "bear", Guess: "growthRate" } ? f with { Value = -1.5 } : f))
        },
        {
            "with a negative exit multiple",
            ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Select(f => f is { Scenario: "base", Guess: "exitMultiple" } ? f with { Value = -3 } : f))
        },
        {
            "with a loss on a P/E multiple",
            ScriptedAnswer.With(ScriptedAnswer.TwelveFigures().Select(f => f is { Scenario: "bull", Guess: "futureNetMargin" } ? f with { Value = -0.1 } : f))
        },
        { "with a verdict, which only a Review gives", WithBaseGrowth(f => f with { Verdict = "agrees" }) },
        { "with a figure's value left out", ScriptedAnswer.Without("value") },
        { "with a figure's Rationale left out", ScriptedAnswer.Without("rationale") },
        { "with a figure's Basis given as null", ScriptedAnswer.Without("basis", asNull: true) },
        { "that is not JSON at all", "{\"summary\": \"Apple grows steadily.\", \"figures\": [" },
    };

    [Theory]
    [MemberData(nameof(RejectedAnswers))]
    public async Task An_answer_that_fails_the_check_never_reaches_the_client_as_a_proposal(string why, string answer)
    {
        var client = await SignedInClient(new ScriptedAiModel(answer, Searched));

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events();

        Assert.DoesNotContain(events, e => e.Type() == "proposal");
        Assert.True(events[^1].Type() == "failed", $"An answer {why} ends in a failure.");
    }

    [Fact]
    public async Task A_sourced_figure_linking_a_page_the_search_returned_reaches_the_client()
    {
        var figures = ScriptedAnswer.TwelveFigures().Select(f => f is { Scenario: "base", Guess: "growthRate" } ? f.SourcedFrom(EarningsRelease) : f);
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(figures), Searched));

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events();

        var proposal = events[^1];
        Assert.Equal("proposal", proposal.Type());
        var growth = Assert.Single(proposal.GetProperty("figures").EnumerateArray(), f =>
            f.GetProperty("scenario").GetString() == "base" && f.GetProperty("guess").GetString() == "growthRate");
        Assert.Equal([EarningsRelease], growth.GetProperty("sources").EnumerateArray().Select(u => u.GetString()));
        Assert.False(proposal.GetProperty("noRecentSources").GetBoolean());
    }

    [Fact]
    public async Task An_answer_with_no_sourced_figure_is_passed_on_flagged_and_counted()
    {
        var figures = ScriptedAnswer.TwelveFigures().Select(f => f.Scenario == "bull" ? f with { Basis = "generalKnowledge" } : f);
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(figures), searched: []));

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events();

        var proposal = events[^1];
        Assert.Equal("proposal", proposal.Type());
        Assert.Equal(12, proposal.GetProperty("figures").GetArrayLength());
        Assert.True(proposal.GetProperty("noRecentSources").GetBoolean());
        Assert.Equal(9, await Remaining(client));
    }

    [Fact]
    public async Task A_loss_on_a_ps_multiple_is_in_bounds()
    {
        var figures = ScriptedAnswer.TwelveFigures().Select(f => f.Scenario != "bear" ? f
            : f.Guess == "futureNetMargin" ? f with { Value = -0.2 }
            : f.Guess == "exitMultiple" ? f with { Value = 2, MultipleKind = "ps" }
            : f);
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(figures)));

        var events = await (await client.AskForSuggestion("AAPL", EveryHorizon)).Events();

        Assert.Equal("proposal", events[^1].Type());
    }

    [Fact]
    public async Task A_request_for_anything_but_a_suggestion_or_with_a_horizon_below_one_is_a_400()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model);

        var unknownKind = await client.PostAsJsonAsync("/api/ai/AAPL/requests", new { kind = "chat", horizons = EveryHorizon });
        var zeroHorizon = await client.AskForSuggestion("AAPL", new { bear = 0 });

        Assert.Equal((HttpStatusCode.BadRequest, HttpStatusCode.BadRequest), (unknownKind.StatusCode, zeroHorizon.StatusCode));
        Assert.Empty(model.Requests);
        Assert.Equal(10, await Remaining(client));
    }

    private async Task<HttpClient> SignedInClient(IAiModel model, Action<IServiceCollection>? services = null, int? keepAliveSeconds = null)
    {
        var client = factory
            .WithWebHostBuilder(builder =>
            {
                builder
                    .UseSetting(ClaudeOptions.ApiKeySetting, "not-a-real-key")
                    .ConfigureTestServices(s =>
                    {
                        s.AddSingleton<IAiModel>(model);
                        services?.Invoke(s);
                    });
                if (keepAliveSeconds is { } seconds)
                {
                    builder.UseSetting($"{ClaudeOptions.SectionName}:{nameof(ClaudeOptions.KeepAliveSeconds)}", seconds.ToString(CultureInfo.InvariantCulture));
                }
            })
            .CreateBrowserLikeClient();
        await client.RegisterNewUser();
        return client;
    }

    private static HttpRequestMessage SuggestionRequest(string ticker) =>
        new(HttpMethod.Post, $"/api/ai/{ticker}/requests") { Content = JsonContent.Create(new { kind = "suggestion", horizons = EveryHorizon }) };

    private static async Task<JsonElement> NextEvent(StreamReader stream) =>
        JsonSerializer.Deserialize<JsonElement>(await stream.ReadLineAsync() ?? throw new EndOfStreamException());

    private static async Task<int> Remaining(HttpClient client) =>
        (await (await client.GetAsync("/api/ai/AAPL/availability")).Body()).GetProperty("remaining").GetInt32();

    private static string Summary(IEnumerable<JsonElement> events) =>
        string.Concat(events.Where(e => e.Type() == "summary").Select(e => e.GetProperty("text").GetString()));
}

/// <summary>How a test asks for a Suggestion and reads the stream that answers it.</summary>
public static class AiRequests
{
    public static Task<HttpResponseMessage> AskForSuggestion(this HttpClient client, string ticker, object horizons) =>
        client.PostAsJsonAsync($"/api/ai/{ticker}/requests", new { kind = "suggestion", horizons });

    public static Task<HttpResponseMessage> AskForReview(this HttpClient client, string ticker, object horizons, object assumptions) =>
        client.PostAsJsonAsync($"/api/ai/{ticker}/requests", new { kind = "review", horizons, assumptions });

    /// <summary>A request whose Horizons are written as JSON, so a Scenario can be left out or sent null.</summary>
    public static Task<HttpResponseMessage> AskForSuggestion(this HttpClient client, string ticker, string horizonsJson) =>
        client.PostAsync(
            $"/api/ai/{ticker}/requests",
            new StringContent($$"""{ "kind": "suggestion", "horizons": {{horizonsJson}} }""", System.Text.Encoding.UTF8, "application/json"));

    /// <summary>The stream's events, one JSON object a line, in the order they came.</summary>
    public static async Task<List<JsonElement>> Events(this HttpResponseMessage response)
    {
        Assert.Equal("application/x-ndjson", response.Content.Headers.ContentType?.MediaType);
        var lines = (await response.Content.ReadAsStringAsync()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
        return [.. lines.Select(line => JsonSerializer.Deserialize<JsonElement>(line))];
    }

    public static string? Type(this JsonElement streamEvent) => streamEvent.GetProperty("type").GetString();
}

/// <summary>
/// The AI model port answering from a script: the URLs its search returned, then the document in
/// small pieces, as the model would write it, optionally failing partway. Every request it is
/// handed is kept.
/// </summary>
public sealed class ScriptedAiModel(string answer, IReadOnlyList<string>? searched = null) : IAiModel
{
    public List<AiModelRequest> Requests { get; } = [];

    /// <summary>Throw after this many pieces have been given; never, if null.</summary>
    public int? FailAfter { get; init; }

    /// <summary>Decline, as a <c>refusal</c> stop reason does, after this many pieces; never, if null.</summary>
    public int? DeclineAfter { get; init; }

    /// <summary>Say it cannot be reached right now, as when the month's limit is spent, and give nothing.</summary>
    public bool Unavailable { get; init; }

    public async IAsyncEnumerable<AiModelEvent> AnswerAsync(
        AiModelRequest request, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken)
    {
        Requests.Add(request);
        if (Unavailable)
        {
            yield return new AiModelEvent.Unavailable();
            yield break;
        }
        if (searched is not null)
        {
            yield return new AiModelEvent.Searching();
            yield return new AiModelEvent.Searched(searched);
        }
        var given = 0;
        for (var at = 0; at < answer.Length; at += 7)
        {
            if (given == DeclineAfter)
            {
                yield return new AiModelEvent.Declined();
                yield break;
            }
            if (given++ == FailAfter) throw new HttpRequestException("The model went away.");
            await Task.Yield();
            yield return new AiModelEvent.Text(answer.Substring(at, Math.Min(7, answer.Length - at)));
        }
        if (given == FailAfter) throw new HttpRequestException("The model went away.");
    }
}

/// <summary>
/// A fake clock that says each time a timer is started on it, so a test can move it on only once
/// the code under test is waiting for it.
/// </summary>
public sealed class TimerWatchingClock(FakeTimeProvider clock) : TimeProvider
{
    private readonly SemaphoreSlim _timersStarted = new(0);

    /// <summary>Done once a timer not yet waited for has been started.</summary>
    public Task TimerStarted => _timersStarted.WaitAsync();

    public void Advance(TimeSpan delta) => clock.Advance(delta);

    public override DateTimeOffset GetUtcNow() => clock.GetUtcNow();

    public override long GetTimestamp() => clock.GetTimestamp();

    public override long TimestampFrequency => clock.TimestampFrequency;

    public override TimeZoneInfo LocalTimeZone => clock.LocalTimeZone;

    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
    {
        var timer = clock.CreateTimer(callback, state, dueTime, period);
        _timersStarted.Release();
        return timer;
    }
}

/// <summary>
/// The AI model port saying nothing at all, as the model does while it thinks and searches, until
/// the test releases it; then the whole answer at once.
/// </summary>
public sealed class HeldAiModel(string answer) : IAiModel
{
    private readonly TaskCompletionSource _asked = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _released = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _abandoned = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>Done once the port has been handed a request.</summary>
    public Task Asked => _asked.Task;

    /// <summary>Done once the request it was handed has been cancelled.</summary>
    public Task Abandoned => _abandoned.Task;

    public void Release() => _released.TrySetResult();

    public async IAsyncEnumerable<AiModelEvent> AnswerAsync(
        AiModelRequest request, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken)
    {
        _asked.TrySetResult();
        try
        {
            await _released.Task.WaitAsync(cancellationToken);
        }
        catch (OperationCanceledException)
        {
            _abandoned.TrySetResult();
            throw;
        }
        yield return new AiModelEvent.Text(answer);
    }
}

/// <summary>
/// The AI model port failing the moment it is asked, before it hands back anything to read, as a
/// port that checks its request before it streams can.
/// </summary>
public sealed class UnaskableAiModel : IAiModel
{
    public IAsyncEnumerable<AiModelEvent> AnswerAsync(AiModelRequest request, CancellationToken cancellationToken) =>
        throw new HttpRequestException("The model could not be reached.");
}

/// <summary>Another port's answer, given whole, that then fails as it is closed.</summary>
public sealed class UnclosableAiModel(IAiModel inner) : IAiModel
{
    public IAsyncEnumerable<AiModelEvent> AnswerAsync(AiModelRequest request, CancellationToken cancellationToken) =>
        new Answer(inner.AnswerAsync(request, cancellationToken));

    private sealed class Answer(IAsyncEnumerable<AiModelEvent> inner) : IAsyncEnumerable<AiModelEvent>
    {
        public IAsyncEnumerator<AiModelEvent> GetAsyncEnumerator(CancellationToken cancellationToken = default) =>
            new Events(inner.GetAsyncEnumerator(cancellationToken));
    }

    private sealed class Events(IAsyncEnumerator<AiModelEvent> inner) : IAsyncEnumerator<AiModelEvent>
    {
        public AiModelEvent Current => inner.Current;

        public ValueTask<bool> MoveNextAsync() => inner.MoveNextAsync();

        public async ValueTask DisposeAsync()
        {
            await inner.DisposeAsync();
            throw new HttpRequestException("The model's connection failed to close.");
        }
    }
}

/// <summary>Every log entry of Error or above the host writes.</summary>
public sealed class CapturedLogs : ILoggerProvider
{
    public System.Collections.Concurrent.ConcurrentQueue<string> Errors { get; } = new();

    public ILogger CreateLogger(string categoryName) => new Logger(this, categoryName);

    public void Dispose() { }

    private sealed class Logger(CapturedLogs logs, string category) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Error;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(logLevel)) logs.Errors.Enqueue($"{category}: {formatter(state, exception)} {exception}");
        }
    }
}

/// <summary>Answers as the model writes them: one JSON document, a summary then a flat list of figures.</summary>
public static class ScriptedAnswer
{
    public sealed record Figure(
        string Scenario,
        string Guess,
        double Value,
        string? MultipleKind = null,
        string Basis = "filedFigures",
        IReadOnlyList<string>? Sources = null,
        string? Rationale = null,
        string? Verdict = null)
    {
        public Figure SourcedFrom(params string[] links) => this with { Basis = "sourced", Sources = links };
    }

    /// <summary>All twelve, in bounds: Bear, Base and Bull growing 4%, 8% and 12%, on P/E 15, 20 and 30.</summary>
    public static List<Figure> TwelveFigures() =>
    [
        .. new[] { ("bear", 0.04, 15.0), ("base", 0.08, 20.0), ("bull", 0.12, 30.0) }.SelectMany(s => new[]
        {
            new Figure(s.Item1, "growthRate", s.Item2),
            new Figure(s.Item1, "futureNetMargin", 0.25),
            new Figure(s.Item1, "exitMultiple", s.Item3, "pe"),
            new Figure(s.Item1, "dilutionRate", -0.01),
        }),
    ];

    public static string Complete(string summary = "Apple grows steadily.") => With(TwelveFigures(), summary);

    /// <summary>
    /// All twelve, with one field of the Bear dilution figure left out (or given as null). The
    /// dilution figure, because a 0 there would be in bounds.
    /// </summary>
    public static string Without(string field, bool asNull = false)
    {
        var answer = System.Text.Json.Nodes.JsonNode.Parse(Complete())!;
        var figure = answer["figures"]!.AsArray()
            .Single(f => (string?)f!["scenario"] == "bear" && (string?)f!["guess"] == "dilutionRate")!.AsObject();
        if (asNull) figure[field] = null;
        else figure.Remove(field);
        return answer.ToJsonString();
    }

    public static string With(IEnumerable<Figure> figures, string summary = "Apple grows steadily.") =>
        JsonSerializer.Serialize(new
        {
            summary,
            figures = figures.Select(f => new
            {
                scenario = f.Scenario,
                guess = f.Guess,
                value = f.Value,
                multipleKind = f.MultipleKind,
                rationale = f.Rationale ?? $"Why {f.Scenario} {f.Guess} is {f.Value}.",
                basis = f.Basis,
                sources = f.Sources ?? [],
                verdict = f.Verdict,
            }),
        });
}
