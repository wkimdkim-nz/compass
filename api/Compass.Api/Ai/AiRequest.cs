using Compass.Api.Data;
using Compass.Api.Tickers;

namespace Compass.Api.Ai;

/// <summary>What the page sends to ask for a Suggestion. No text of the user's own reaches the model (ADR 0012).</summary>
/// <param name="Kind"><c>suggestion</c>; a Review is still to come.</param>
/// <param name="Horizons">The Horizon of each Scenario the user has one for, by name. A Scenario left out, or null, has none.</param>
public sealed record AiRequestBody(string? Kind, IReadOnlyDictionary<string, int?>? Horizons);

public static class Horizons
{
    /// <summary>
    /// Every one of Bear, Base and Bull with a Horizon (ADR 0012, amended 2026-12-05). One without
    /// takes the Base Scenario's, else the first Scenario's that has one, else the Horizon the
    /// Ticker lookup seeds. Decided here and nowhere else: the value told to the model is the value
    /// the page writes into a column the proposal adds, and the page is sent it.
    /// </summary>
    public static IReadOnlyDictionary<string, int> Resolve(IReadOnlyDictionary<string, int?>? sent)
    {
        int? Given(string name) => sent is not null && sent.TryGetValue(name, out var horizon) ? horizon : null;
        var fallback = Given("base") ?? Scenario.Names.Select(Given).FirstOrDefault(h => h is not null) ?? ScenarioSeeder.Horizon;
        return Scenario.Names.ToDictionary(name => name, name => Given(name) ?? fallback);
    }
}
