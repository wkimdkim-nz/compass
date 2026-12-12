using Compass.Api.Data;
using Compass.Api.Projections;
using Compass.Api.Tickers;

namespace Compass.Api.Ai;

/// <summary>What the page sends to ask for a Suggestion or a Review. No text of the user's own reaches the model (ADR 0012).</summary>
/// <param name="Kind"><c>suggestion</c> or <c>review</c>.</param>
/// <param name="Horizons">The Horizon of each Scenario the user has one for, by name. A Scenario left out, or null, has none.</param>
/// <param name="Assumptions">A Review's alone: the user's assumptions for each Scenario, by name.</param>
public sealed record AiRequestBody(
    string? Kind,
    IReadOnlyDictionary<string, int?>? Horizons,
    IReadOnlyDictionary<string, UserAssumptions>? Assumptions = null);

/// <summary>
/// One Scenario's guesses as the user has them, for a Review to comment on. Decimals (ADR 0011).
/// A null figure is a blank field, which the Review proposes a figure for.
/// </summary>
public sealed record UserAssumptions(
    double? GrowthRate,
    double? FutureNetMargin,
    ExitMultipleRequest? ExitMultiple,
    double? DilutionRate);

/// <summary>A Scenario's Horizon as decided, and where it came from.</summary>
/// <param name="Years">The Horizon.</param>
/// <param name="From"><c>own</c>, the Horizon the request carried for this Scenario; the name of the
/// Scenario whose Horizon it took; or <c>default</c>, the Horizon the Ticker lookup seeds.</param>
public sealed record ResolvedHorizon(int Years, string From)
{
    public const string Own = "own";
    public const string Default = "default";
}

public static class Horizons
{
    /// <summary>
    /// Every one of Bear, Base and Bull with a Horizon (ADR 0012, amended 2026-12-05). One without
    /// takes the Base Scenario's, else the first Scenario's that has one, else the Horizon the
    /// Ticker lookup seeds. Decided here and nowhere else: the value told to the model is the value
    /// the page writes into a column the proposal adds, and the page is sent it with where it came from.
    /// </summary>
    public static IReadOnlyDictionary<string, ResolvedHorizon> Resolve(IReadOnlyDictionary<string, int?>? sent)
    {
        int? Given(string name) => sent is not null && sent.TryGetValue(name, out var horizon) ? horizon : null;
        var donor = Given("base") is not null ? "base" : Scenario.Names.FirstOrDefault(name => Given(name) is not null);
        var fallback = donor is null
            ? new ResolvedHorizon(ScenarioSeeder.Horizon, ResolvedHorizon.Default)
            : new ResolvedHorizon(Given(donor)!.Value, donor);
        return Scenario.Names.ToDictionary(
            name => name,
            name => Given(name) is { } own ? new ResolvedHorizon(own, ResolvedHorizon.Own) : fallback);
    }
}
