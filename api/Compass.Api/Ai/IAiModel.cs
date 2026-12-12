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
/// resolved, the Horizons, and for a Review the user's assumptions. Nothing in it identifies the
/// caller, and none of the seeded guesses, so that a Suggestion does not lean on the figures it is
/// there to supply (ADR 0012).
/// </summary>
/// <param name="BaseFacts">Carries the figures-to date.</param>
/// <param name="Horizons">The Horizon of each of Bear, Base and Bull, by name.</param>
/// <param name="Assumptions">A Review's alone, and null for a Suggestion: the user's assumptions
/// for each of Bear, Base and Bull, by name, blanks included.</param>
public sealed record AiModelRequest(
    AiRequestKind Kind,
    string Ticker,
    string CompanyName,
    long Cik,
    BaseFactsResponse BaseFacts,
    IReadOnlyList<AnnualFigures> History,
    IReadOnlyDictionary<string, int> Horizons,
    IReadOnlyDictionary<string, UserAssumptions>? Assumptions)
{
    public static AiModelRequest For(
        AiRequestKind kind,
        TickerResponse company,
        IReadOnlyDictionary<string, int> horizons,
        IReadOnlyDictionary<string, UserAssumptions>? assumptions) =>
        new(kind, company.Ticker, company.CompanyName, company.Cik, company.BaseFacts, company.History, horizons, assumptions);
}

/// <summary>What the model gives as it answers.</summary>
public abstract record AiModelEvent
{
    private AiModelEvent() { }

    /// <summary>The next piece of the answer: the text of one JSON document, piece by piece.</summary>
    public sealed record Text(string Piece) : AiModelEvent;

    /// <summary>
    /// The model declined to answer (a <c>refusal</c> stop reason). Nothing follows it; what was
    /// written before it is not an answer.
    /// </summary>
    public sealed record Declined : AiModelEvent;

    /// <summary>
    /// The model cannot be asked right now, as when the month's spending limit is reached. Nothing
    /// follows it. The response has begun by the time the model is asked, so this cannot be a 503.
    /// </summary>
    public sealed record Unavailable : AiModelEvent;

    /// <summary>A web search has begun. What it searches for is not passed on.</summary>
    public sealed record Searching : AiModelEvent;

    /// <summary>The URLs a web search returned. A source link in the answer must be one of them.</summary>
    public sealed record Searched(IReadOnlyList<string> Urls) : AiModelEvent;
}

/// <summary>
/// The port Suggest and Review reach the AI model through (ADR 0012), in the manner of the
/// market-data ports. Nothing is registered behind it until there is a key to reach Claude with,
/// and no stub that makes up an answer is ever registered in a running app: a canned answer shown
/// to a user would mislead.
/// </summary>
public interface IAiModel
{
    /// <summary>The answer as the model writes it, with the URLs each of its searches returned.</summary>
    IAsyncEnumerable<AiModelEvent> AnswerAsync(AiModelRequest request, CancellationToken cancellationToken);
}
