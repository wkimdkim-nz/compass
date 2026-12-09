using Compass.Api.Data;
using Compass.Api.Tickers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Compass.Api.Ai;

/// <param name="Configured">False when the API has no Claude key: the feature is off for everyone.</param>
/// <param name="Eligible">
/// Whether the Ticker lookup resolves the Company. A company it does not (typed in by hand) has no
/// confirmed identity or filed history to reason from; one whose quote alone failed is still eligible.
/// </param>
/// <param name="Remaining">The caller's requests left today: never below nothing.</param>
/// <param name="ResetsAt">The next UTC midnight, when the day's count starts again.</param>
public sealed record AiAvailabilityResponse(
    bool Configured,
    bool Eligible,
    int DailyLimit,
    int Remaining,
    DateTimeOffset ResetsAt);

/// <summary>
/// Whether Suggest and Review can run for a Company and a caller, worked out with no call to the
/// AI model, so that the buttons' state costs nothing (ADR 0012).
/// </summary>
public sealed class AiAvailability(
    IOptions<ClaudeOptions> options,
    TickerLookup lookup,
    AppDbContext db,
    TimeProvider clock)
{
    public async Task<AiAvailabilityResponse> ForAsync(Guid userId, string ticker, CancellationToken cancellationToken)
    {
        // Decided here, not taken from the browser: the lookup is the only thing that resolves a Company.
        var eligible = await lookup.LookUpAsync(ticker, cancellationToken) is TickerLookupResult.Found;

        var today = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        var used = await db.AiUsage
            .Where(u => u.UserId == userId && u.Day == today)
            .Select(u => u.Requests)
            .SingleOrDefaultAsync(cancellationToken);
        var limit = options.Value.DailyLimit;

        return new AiAvailabilityResponse(
            options.Value.IsConfigured,
            eligible,
            limit,
            Math.Max(0, limit - used),
            new DateTimeOffset(today.AddDays(1), TimeOnly.MinValue, TimeSpan.Zero));
    }
}
