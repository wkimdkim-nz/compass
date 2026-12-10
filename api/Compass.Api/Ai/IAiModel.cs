using Compass.Api.MarketData;
using Compass.Api.Tickers;

namespace Compass.Api.Ai;

public enum AiRequestKind
{
    Suggestion,
    Review,
}

/// <summary>
/// What the model is told about a request: Compass's own figures for a Company the Ticker lookup
/// resolved, and the Horizons. Nothing in it identifies the caller, and none of the seeded
/// guesses, so that a Suggestion does not lean on the figures it is there to supply (ADR 0012).
/// </summary>
/// <param name="BaseFacts">Carries the figures-to date.</param>
/// <param name="Horizons">The Horizon of each of Bear, Base and Bull, by name.</param>
public sealed record AiModelRequest(
    AiRequestKind Kind,
    string Ticker,
    string CompanyName,
    long Cik,
    BaseFactsResponse BaseFacts,
    IReadOnlyList<AnnualFigures> History,
    IReadOnlyDictionary<string, int> Horizons)
{
    public static AiModelRequest For(AiRequestKind kind, TickerResponse company, IReadOnlyDictionary<string, int> horizons) =>
        new(kind, company.Ticker, company.CompanyName, company.Cik, company.BaseFacts, company.History, horizons);
}

/// <summary>
/// The port Suggest and Review reach the AI model through (ADR 0012), in the manner of the
/// market-data ports. Nothing is registered behind it until there is a key to reach Claude with,
/// and no stub that makes up an answer is ever registered in a running app: a canned answer shown
/// to a user would mislead.
/// </summary>
public interface IAiModel
{
    /// <summary>The answer as the model writes it: the text of one JSON document, piece by piece.</summary>
    IAsyncEnumerable<string> AnswerAsync(AiModelRequest request, CancellationToken cancellationToken);
}
