using System.Security.Claims;
using Compass.Api.Auth;

namespace Compass.Api.Ai;

/// <summary>Suggest and Review (ADR 0012). Signed-in users only.</summary>
public static class AiEndpoints
{
    public static IEndpointRouteBuilder MapAiEndpoints(this IEndpointRouteBuilder routes)
    {
        var ai = routes.MapGroup("/api/ai").RequireAuthorization();

        ai.MapGet("/{ticker}/availability", async (
                string ticker,
                ClaimsPrincipal caller,
                AiAvailability availability,
                CancellationToken cancellationToken) =>
            Results.Ok(await availability.ForAsync(caller.UserId(), ticker, cancellationToken)));

        ai.MapPost("/{ticker}/requests", (
                string ticker,
                AiRequestBody body,
                ClaimsPrincipal caller,
                AiSuggestions suggestions,
                CancellationToken cancellationToken) =>
            suggestions.AskAsync(caller.UserId(), ticker, body, cancellationToken));

        return routes;
    }
}
