namespace Compass.Api.Data;

/// <summary>
/// How many Suggest and Review requests one user has made on one UTC day (ADR 0012): the API's
/// first rate limit. One row per user per day; it goes with the user.
/// </summary>
public class AiUsage
{
    public Guid UserId { get; set; }

    /// <summary>The UTC day the requests were made on, which turns at UTC midnight.</summary>
    public DateOnly Day { get; set; }

    public int Requests { get; set; }
}
