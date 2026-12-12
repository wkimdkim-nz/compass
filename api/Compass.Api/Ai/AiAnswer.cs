using System.Globalization;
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
/// <param name="Verdict">A Review's alone: <c>agrees</c> where it returns the user's figure as the
/// field prints it, <c>disagrees</c> where it offers its own, <c>fillsBlank</c> where the field was blank.
/// The model gives one, and the check replaces it with the one the two figures bear out.</param>
public sealed record ProposedFigure(
    string Scenario,
    string Guess,
    double Value,
    string Rationale,
    string Basis,
    IReadOnlyList<string> Sources,
    string? MultipleKind = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Verdict = null);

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

    public const string Agrees = "agrees", Disagrees = "disagrees", FillsBlank = "fillsBlank";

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
    /// twice, each Scenario's within the bounds the calculator accepts at its Horizon as Accept
    /// writes them into the form (to the digits the page prints, ADR 0011), and each
    /// with its reasons (ADR 0012): a Rationale, one Basis, a link if it is sourced and none if
    /// not, and every link inside the allow-list and one the search returned. A kind belongs to
    /// an exit multiple alone. A Review's figures each carry a verdict, and a Suggestion's none.
    /// A Review's verdicts are passed on as the figures bear them out, not as the model gave them:
    /// how close two figures print, and what the calculator accepts, are Compass's to know, and
    /// an answer is not thrown away over a verdict Compass can settle itself. Null if not.
    /// </summary>
    /// <param name="assumptions">A Review's: the user's assumptions it was given. Null for a Suggestion.</param>
    public static AiAnswer? Check(
        string document,
        IReadOnlyDictionary<string, int> horizons,
        AllowedSources allowed,
        IReadOnlySet<string> searched,
        IReadOnlyDictionary<string, UserAssumptions>? assumptions)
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
        if (assumptions is null)
        {
            if (answer.Figures.Any(f => f.Verdict is not null)) return null;
        }
        else
        {
            if (!answer.Figures.All(f => f.Verdict is Agrees or Disagrees or FillsBlank)) return null;
            var figures = answer.Figures;
            answer = answer with
            {
                Figures = [.. figures.Select(f => f with
                {
                    Verdict = VerdictOn(f, assumptions[f.Scenario], figures.Where(g => g.Scenario == f.Scenario).ToList(), horizons[f.Scenario]),
                })],
            };
        }

        return Scenario.Names.All(name => InBounds([.. answer.Figures.Where(f => f.Scenario == name).Select(AsWritten)], horizons[name]))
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
    /// The verdict a Review's figure bears out on the one the user gave: a blank field is filled,
    /// a figure that comes back as its field prints it, kind and all, is agreed with, and any
    /// other is not. A figure the calculator cannot use in the Scenario is never agreed with,
    /// however close the Review's comes, since agreeing leaves it in the form for Accept to skip.
    /// </summary>
    private static string VerdictOn(ProposedFigure figure, UserAssumptions yours, IReadOnlyList<ProposedFigure> scenario, int horizon)
    {
        var (value, kind) = figure.Guess switch
        {
            "growthRate" => (yours.GrowthRate, null),
            "futureNetMargin" => (yours.FutureNetMargin, null),
            "exitMultiple" => (yours.ExitMultiple?.Value, yours.ExitMultiple?.Kind),
            _ => (yours.DilutionRate, (string?)null),
        };
        if (value is not { } given) return FillsBlank;
        var same = kind == figure.MultipleKind
            && Printed(figure.Value, figure.Guess) == Printed(given, figure.Guess)
            && InBounds([.. scenario.Select(f => f.Guess == figure.Guess ? f with { Value = given } : AsWritten(f))], horizon);
        return same ? Agrees : Disagrees;
    }

    /// <summary>
    /// A figure as its field prints it: a percent or a multiple to one decimal (ADR 0011), as the
    /// page's <c>toUi</c> does, so that a Review cannot disagree with a figure by less than the
    /// page shows, nor be held to digits the page never shows. Both divide by the same 0.01 and
    /// round the double's exact value, a tie away from zero as <c>toFixed</c> breaks it: .NET's
    /// own <c>F1</c> breaks it to even, and would print 80.25 as 80.2 where the page shows 80.3.
    /// </summary>
    private static string Printed(double value, string guess)
    {
        var scaled = guess == "exitMultiple" ? value : value / 0.01;
        var shown = Math.Abs(scaled);
        // From 2^53 a double is a whole number, so has no tie to break, and may outgrow a decimal.
        var digits = shown >= 1e16
            ? shown.ToString("F1", CultureInfo.InvariantCulture)
            : Math.Round(decimal.Parse(shown.ToString("F30", CultureInfo.InvariantCulture), CultureInfo.InvariantCulture), 1, MidpointRounding.AwayFromZero)
                .ToString("F1", CultureInfo.InvariantCulture);
        return scaled < 0 && digits != "0.0" ? $"-{digits}" : digits;
    }

    /// <summary>
    /// A proposed figure as Accept writes it into the form: as printed, then back to the wire as
    /// the page's <c>toWire</c> takes it, to twelve significant digits. A figure in bounds only
    /// past the digits the page prints, dilution of -99.96% say, would be written as -100%, which
    /// the calculator rejects.
    /// </summary>
    private static ProposedFigure AsWritten(ProposedFigure figure)
    {
        var printed = double.Parse(Printed(figure.Value, figure.Guess), CultureInfo.InvariantCulture);
        var wire = figure.Guess == "exitMultiple" ? printed : printed * 0.01;
        return figure with { Value = double.Parse(wire.ToString("G12", CultureInfo.InvariantCulture), CultureInfo.InvariantCulture) };
    }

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
