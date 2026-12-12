using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Compass.Api.Ai;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace Compass.Api.Tests;

/// <summary>
/// A Review through the HTTP seam (ADR 0012): the same engine and answer as a Suggestion, given
/// the user's own assumptions, with a verdict on each figure.
/// </summary>
public class AiReviewTests(CompassApiFactory factory) : IClassFixture<CompassApiFactory>
{
    private static readonly object EveryHorizon = new { bear = 5, @base = 5, bull = 5 };

    /// <summary>
    /// The user's assumptions as the scripted answer's twelve figures would review them: Bear and
    /// Base as the answer has them, Bull's growth 20% where the answer says 12%, and Bull's
    /// dilution left blank.
    /// </summary>
    private static readonly object Assumptions = new
    {
        bear = Scenario(0.04, 15),
        @base = Scenario(0.08, 20),
        bull = new
        {
            growthRate = 0.20,
            futureNetMargin = 0.25,
            exitMultiple = new { kind = "pe", value = 30.0 },
            dilutionRate = (double?)null,
        },
    };

    private static object Scenario(double growth, double multiple) => new
    {
        growthRate = growth,
        futureNetMargin = 0.25,
        exitMultiple = new { kind = "pe", value = multiple },
        dilutionRate = -0.01,
    };

    /// <summary>The scripted twelve, each with the verdict it has on <see cref="Assumptions"/>.</summary>
    private static List<ScriptedAnswer.Figure> Reviewed() =>
    [
        .. ScriptedAnswer.TwelveFigures().Select(f => f with
        {
            Verdict = f switch
            {
                { Scenario: "bull", Guess: "growthRate" } => "disagrees",
                { Scenario: "bull", Guess: "dilutionRate" } => "fillsBlank",
                _ => "agrees",
            },
        }),
    ];

    [Fact]
    public async Task A_review_hands_the_model_the_users_assumptions_blanks_included()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.With(Reviewed()));
        var client = await SignedInClient(model);

        var response = await client.AskForReview("AAPL", EveryHorizon, Assumptions);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var told = Assert.Single(model.Requests);
        Assert.Equal(AiRequestKind.Review, told.Kind);
        Assert.NotNull(told.Assumptions);
        var bull = told.Assumptions["bull"];
        Assert.Equal((0.20, 0.25, "pe", 30.0, (double?)null), (bull.GrowthRate, bull.FutureNetMargin, bull.ExitMultiple?.Kind, bull.ExitMultiple?.Value, bull.DilutionRate));
        Assert.Equal(-0.01, told.Assumptions["bear"].DilutionRate);
    }

    [Fact]
    public async Task A_suggestion_hands_the_model_no_assumptions()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model);

        await client.AskForSuggestion("AAPL", EveryHorizon);

        Assert.Null(Assert.Single(model.Requests).Assumptions);
    }

    [Fact]
    public async Task A_reviews_proposal_carries_each_figures_verdict()
    {
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(Reviewed())));

        var events = await (await client.AskForReview("AAPL", EveryHorizon, Assumptions)).Events();

        var proposal = events[^1];
        Assert.Equal("proposal", proposal.Type());
        var verdicts = proposal.GetProperty("figures").EnumerateArray().ToDictionary(
            f => $"{f.GetProperty("scenario").GetString()}.{f.GetProperty("guess").GetString()}",
            f => f.GetProperty("verdict").GetString());
        Assert.Equal(12, verdicts.Count);
        Assert.Equal(("agrees", "disagrees", "fillsBlank"), (verdicts["bear.growthRate"], verdicts["bull.growthRate"], verdicts["bull.dilutionRate"]));
    }

    private static string ReviewedWith(string scenario, string guess, Func<ScriptedAnswer.Figure, ScriptedAnswer.Figure> change) =>
        ScriptedAnswer.With(Reviewed().Select(f => f.Scenario == scenario && f.Guess == guess ? change(f) : f));

    public static TheoryData<string, string> RejectedReviews => new()
    {
        { "missing a figure's verdict", ReviewedWith("base", "growthRate", f => f with { Verdict = null }) },
        { "with a verdict that is none of the three", ReviewedWith("base", "growthRate", f => f with { Verdict = "fine" }) },
        { "missing a figure", ScriptedAnswer.With(Reviewed().Skip(1)) },
    };

    [Theory]
    [MemberData(nameof(RejectedReviews))]
    public async Task A_review_without_a_verdict_on_each_of_twelve_figures_ends_in_a_failure(string why, string answer)
    {
        var client = await SignedInClient(new ScriptedAiModel(answer));

        var events = await (await client.AskForReview("AAPL", EveryHorizon, Assumptions)).Events();

        Assert.DoesNotContain(events, e => e.Type() == "proposal");
        Assert.True(events[^1].Type() == "failed", $"A Review {why} ends in a failure.");
    }

    public static TheoryData<string, string, string, Func<ScriptedAnswer.Figure, ScriptedAnswer.Figure>, string> MisjudgedReviews => new()
    {
        { "agreeing with a figure it changes", "bear", "growthRate", f => f with { Value = 0.05 }, "disagrees" },
        { "agreeing with an exit multiple whose kind it changes", "bear", "exitMultiple", f => f with { MultipleKind = "ps", Value = 15 }, "disagrees" },
        { "disagreeing with a figure it returns unchanged", "base", "growthRate", f => f with { Verdict = "disagrees" }, "agrees" },
        { "filling a field the user filled", "base", "growthRate", f => f with { Verdict = "fillsBlank", Value = 0.09 }, "disagrees" },
        { "agreeing with a blank field", "bull", "dilutionRate", f => f with { Verdict = "agrees" }, "fillsBlank" },
        { "disagreeing with a blank field", "bull", "dilutionRate", f => f with { Verdict = "disagrees" }, "fillsBlank" },
    };

    [Theory]
    [MemberData(nameof(MisjudgedReviews))]
    public async Task A_reviews_verdict_is_passed_on_as_the_figures_bear_it_out_whatever_the_model_gave(
        string why, string scenario, string guess, Func<ScriptedAnswer.Figure, ScriptedAnswer.Figure> change, string verdict)
    {
        var client = await SignedInClient(new ScriptedAiModel(ReviewedWith(scenario, guess, change)));

        var events = await (await client.AskForReview("AAPL", EveryHorizon, Assumptions)).Events();

        Assert.True(events[^1].Type() == "proposal", $"A Review {why} is still passed on.");
        Assert.True(VerdictOf(events[^1], scenario, guess) == verdict, $"A Review {why} is passed on as one that {verdict}.");
    }

    private static string? VerdictOf(JsonElement proposal, string scenario, string guess) =>
        proposal.GetProperty("figures").EnumerateArray()
            .Single(f => f.GetProperty("scenario").GetString() == scenario && f.GetProperty("guess").GetString() == guess)
            .GetProperty("verdict").GetString();

    [Fact]
    public async Task A_review_agrees_with_a_figure_the_user_wrote_with_a_binary_tail()
    {
        // 7.7% as the page sends it may carry a tail the model does not write back.
        var assumptions = new { bear = Scenario(0.04 + 1e-15, 15), @base = Scenario(0.08, 20), bull = Scenario(0.12, 30) };
        var figures = ScriptedAnswer.TwelveFigures().Select(f => f with { Verdict = "agrees" });
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(figures)));

        var events = await (await client.AskForReview("AAPL", EveryHorizon, assumptions)).Events();

        Assert.Equal("proposal", events[^1].Type());
    }

    public static TheoryData<string, string, double, double, string, string> JudgedAsPrinted => new()
    {
        // Figures are judged as their field prints them, a percent to one decimal (ADR 0011),
        // whichever verdict the model gave.
        { "disagreeing with 8% by less than the page prints", "growthRate", 0.08, 0.0804, "disagrees", "agrees" },
        { "agreeing with 8% by returning 8.04%", "growthRate", 0.08, 0.0804, "agrees", "agrees" },
        { "agreeing with 8.04% by returning 8%", "growthRate", 0.0804, 0.08, "agrees", "agrees" },
        { "disagreeing with 8% by returning 8.14%", "growthRate", 0.08, 0.0814, "disagrees", "disagrees" },
        // 80.25% exactly, which the page's toFixed prints as 80.3, not .NET's 80.2.
        { "agreeing with 80.3% by returning 80.25%", "growthRate", 0.803, 0.8025, "agrees", "agrees" },
        { "disagreeing with 80.3% by returning 80.25%", "growthRate", 0.803, 0.8025, "disagrees", "agrees" },
        // A figure the calculator rejects is never agreed with, however close the Review's comes.
        { "agreeing with growth just below -100%", "growthRate", -1.0000000001, -1, "agrees", "disagrees" },
        { "disagreeing with growth just below -100%", "growthRate", -1.0000000001, -1, "disagrees", "disagrees" },
        { "agreeing with dilution of -100%", "dilutionRate", -1, -0.999, "agrees", "disagrees" },
        { "disagreeing with dilution of -100%", "dilutionRate", -1, -0.999, "disagrees", "disagrees" },
        // -99.96% prints, and is accepted, as -100%: the user would be handed back what they had.
        { "disagreeing with dilution of -100% by a figure that prints as -100%", "dilutionRate", -1, -0.9996, "disagrees", "failed" },
        { "agreeing with a negative margin on P/E", "futureNetMargin", -0.0001, 0, "agrees", "disagrees" },
        { "disagreeing with a negative margin on P/E", "futureNetMargin", -0.0001, 0, "disagrees", "disagrees" },
    };

    [Theory]
    [MemberData(nameof(JudgedAsPrinted))]
    public async Task A_reviews_verdict_is_judged_as_the_field_prints_the_figure_and_within_the_calculators_bounds(
        string why, string guess, double yours, double proposed, string said, string ends)
    {
        var @base = new Dictionary<string, object?>
        {
            ["growthRate"] = 0.08,
            ["futureNetMargin"] = 0.25,
            ["exitMultiple"] = new { kind = "pe", value = 20.0 },
            ["dilutionRate"] = -0.01,
            [guess] = yours,
        };
        var assumptions = new { bear = Scenario(0.04, 15), @base, bull = Scenario(0.12, 30) };
        var figures = ScriptedAnswer.TwelveFigures().Select(f => f.Scenario == "base" && f.Guess == guess
            ? f with { Value = proposed, Verdict = said }
            : f with { Verdict = "agrees" });
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(figures)));

        var events = await (await client.AskForReview("AAPL", EveryHorizon, assumptions)).Events();

        var ended = events[^1].Type() == "proposal" ? VerdictOf(events[^1], "base", guess) : events[^1].Type();
        Assert.True(ended == ends, $"A Review {why} ends in {ends}, not {ended}.");
    }

    [Fact]
    public async Task A_review_and_a_suggestion_count_against_the_same_daily_limit()
    {
        var client = await SignedInClient(new ScriptedAiModel(ScriptedAnswer.With(Reviewed())));

        await client.AskForReview("AAPL", EveryHorizon, Assumptions);
        await client.AskForSuggestion("AAPL", EveryHorizon);

        var availability = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();
        Assert.Equal(8, availability.GetProperty("remaining").GetInt32());
    }

    [Fact]
    public async Task A_review_without_assumptions_or_a_suggestion_with_them_is_a_400_and_not_counted()
    {
        var model = new ScriptedAiModel(ScriptedAnswer.Complete());
        var client = await SignedInClient(model);

        var bareReview = await client.PostAsJsonAsync("/api/ai/AAPL/requests", new { kind = "review", horizons = EveryHorizon });
        var leadingSuggestion = await client.PostAsJsonAsync("/api/ai/AAPL/requests", new { kind = "suggestion", horizons = EveryHorizon, assumptions = Assumptions });
        var badKind = await client.AskForReview("AAPL", EveryHorizon, new { bear = new { exitMultiple = new { kind = "ev", value = 10 } } });

        Assert.Equal(
            (HttpStatusCode.BadRequest, HttpStatusCode.BadRequest, HttpStatusCode.BadRequest),
            (bareReview.StatusCode, leadingSuggestion.StatusCode, badKind.StatusCode));
        Assert.Empty(model.Requests);
        var availability = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();
        Assert.Equal(10, availability.GetProperty("remaining").GetInt32());
    }

    private async Task<HttpClient> SignedInClient(IAiModel model)
    {
        var client = factory
            .WithWebHostBuilder(builder => builder
                .UseSetting(ClaudeOptions.ApiKeySetting, "not-a-real-key")
                .ConfigureTestServices(s => s.AddSingleton<IAiModel>(model)))
            .CreateBrowserLikeClient();
        await client.RegisterNewUser();
        return client;
    }
}
