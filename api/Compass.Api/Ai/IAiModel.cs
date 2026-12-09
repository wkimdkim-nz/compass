using Compass.Api.Tickers;

namespace Compass.Api.Ai;

public enum AiRequestKind
{
    Suggestion,
    Review,
}

/// <summary>
/// What the model is told about a request. Nothing in it identifies the caller (ADR 0012).
/// </summary>
/// <param name="Company">The Ticker lookup's answer: a request is made only for a Company it resolved.</param>
/// <param name="Horizons">The Horizon of each of Bear, Base and Bull, by name.</param>
public sealed record AiModelRequest(
    AiRequestKind Kind,
    TickerResponse Company,
    IReadOnlyDictionary<string, int> Horizons);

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
