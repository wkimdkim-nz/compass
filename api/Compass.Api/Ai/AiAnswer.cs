using System.Text.Json;
using System.Text.Json.Serialization;
using Compass.Api.Data;
using Compass.Api.Projections;

namespace Compass.Api.Ai;

/// <summary>
/// One proposed figure, as the model writes it and as the client is sent it. Decimals and raw
/// values (ADR 0011).
/// </summary>
/// <param name="Scenario"><c>bear</c>, <c>base</c> or <c>bull</c>.</param>
/// <param name="Guess"><c>growthRate</c>, <c>futureNetMargin</c>, <c>exitMultiple</c> or <c>dilutionRate</c>.</param>
/// <param name="MultipleKind"><c>pe</c> or <c>ps</c> on an exit multiple; null, or left out, on any other guess.</param>
/// <param name="Basis"><c>sourced</c>, <c>filedFigures</c> or <c>generalKnowledge</c>.</param>
public sealed record ProposedFigure(
    string Scenario,
    string Guess,
    double Value,
    string Rationale,
    string Basis,
    IReadOnlyList<string> Sources,
    string? MultipleKind = null);

/// <summary>The model's whole answer: the prose, then the figures as a flat list.</summary>
public sealed record AiAnswer(string Summary, IReadOnlyList<ProposedFigure> Figures)
{
    public const string Sourced = "sourced";

    /// <summary>What a figure may rest on, strongest first (glossary, Basis).</summary>
    public static readonly string[] Bases = [Sourced, "filedFigures", "generalKnowledge"];

    /// <summary>
    /// No figure rests on a page the search found: the answer is passed on with a notice that it
    /// rests on the filed figures and general knowledge (ADR 0012).
    /// </summary>
    public bool NoRecentSources => Figures.All(f => f.Basis != Sourced);

    /// <summary>The four guesses a Scenario has a figure for. Never a Base Fact, never the Horizon.</summary>
    public static readonly string[] Guesses = ["growthRate", "futureNetMargin", "exitMultiple", "dilutionRate"];

    // A figure the model leaves a field out of is incomplete, not a zero or a null: without these
    // a missing value would be read as 0, which the calculator accepts.
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Skip,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
    };

    /// <summary>
    /// The answer, if the document is one Compass may pass on: all twelve figures, none given
    /// twice, each Scenario's within the bounds the calculator accepts at its Horizon, and each
    /// with its reasons (ADR 0012): a Rationale, one Basis, a link if it is sourced and none if
    /// not, and every link inside the allow-list and one the search returned. A kind belongs to
    /// an exit multiple alone. Null if not.
    /// </summary>
    public static AiAnswer? Check(
        string document,
        IReadOnlyDictionary<string, int> horizons,
        AllowedSources allowed,
        IReadOnlySet<string> searched)
    {
        AiAnswer? answer;
        try
        {
            answer = JsonSerializer.Deserialize<AiAnswer>(document, Json);
        }
        catch (JsonException)
        {
            return null;
        }
        if (answer?.Summary is null || answer.Figures is null || answer.Figures.Any(f => f is null)) return null;

        var expected = Scenario.Names.SelectMany(name => Guesses.Select(guess => (name, guess))).ToHashSet();
        var given = answer.Figures.Select(f => (f.Scenario, f.Guess)).ToList();
        if (given.Count != expected.Count || !expected.SetEquals(given)) return null;
        if (!answer.Figures.All(f => Reasoned(f, allowed, searched))) return null;

        return Scenario.Names.All(name => InBounds(answer.Figures.Where(f => f.Scenario == name).ToList(), horizons[name]))
            ? answer
            : null;
    }

    /// <summary>A figure without its reasons is a defect, not a degraded answer (ADR 0012).</summary>
    private static bool Reasoned(ProposedFigure figure, AllowedSources allowed, IReadOnlySet<string> searched) =>
        !string.IsNullOrWhiteSpace(figure.Rationale)
        && Bases.Contains(figure.Basis)
        && (figure.Guess == "exitMultiple" || figure.MultipleKind is null)
        && (figure.Basis == Sourced) == (figure.Sources.Count > 0)
        && figure.Sources.All(link => allowed.Admits(link) && searched.Contains(link));

    /// <summary>
    /// Whether the calculator computes a Scenario's four figures. The figures are judged on their
    /// own, against Base Facts of one, so that a Company's own facts (a missing price, say) are
    /// never held against the model.
    /// </summary>
    private static bool InBounds(IReadOnlyList<ProposedFigure> figures, int horizon)
    {
        double Value(string guess) => figures.Single(f => f.Guess == guess).Value;
        var multiple = figures.Single(f => f.Guess == "exitMultiple");
        ExitMultiple? exit = multiple.MultipleKind switch
        {
            Scenario.Pe => new ExitMultiple.Pe(multiple.Value),
            Scenario.Ps => new ExitMultiple.Ps(multiple.Value),
            _ => null,
        };
        if (exit is null) return false;

        var assumptions = new AssumptionSet(Value("growthRate"), Value("futureNetMargin"), exit, Value("dilutionRate"), horizon);
        return ProjectionCalculator.Calculate(new BaseFacts(1, 1, 1), assumptions) is ProjectionResult.Computed;
    }
}
