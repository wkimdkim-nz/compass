namespace Compass.Api.Ai;

/// <summary>
/// What Suggest and Review need to reach Claude, and the limits they run under (ADR 0012). The
/// defaults are in <c>appsettings.json</c>; only the key is a secret.
/// </summary>
public sealed class ClaudeOptions
{
    public const string SectionName = "Claude";

    /// <summary>
    /// The configuration key, in every environment. Locally it comes from <c>dotnet user-secrets</c>;
    /// never from source. Unlike the Finnhub key, its absence does not stop the API starting
    /// anywhere: the feature is reported as not configured instead (ADR 0012).
    /// </summary>
    public const string ApiKeySetting = $"{SectionName}:{nameof(ApiKey)}";

    public string? ApiKey { get; set; }

    /// <summary>Requests per user per UTC day.</summary>
    public int DailyLimit { get; set; }

    public string Model { get; set; } = "";

    /// <summary>The thinking effort asked of the model: <c>low</c>, <c>medium</c> or <c>high</c>.</summary>
    public string Effort { get; set; } = "";

    /// <summary>
    /// The most tokens one answer may take, adaptive thinking included. A measured answer took
    /// under 5,000; the room is for the thinking.
    /// </summary>
    public int MaxTokens { get; set; }

    /// <summary>The most web searches one request may make.</summary>
    public int MaxSearches { get; set; }

    /// <summary>
    /// The longest the answer stream may go without a byte before the API sends one of its own.
    /// Well inside CloudFront's 30-second origin timeout, which the model's own silences, of up to
    /// 18 seconds, come too near (ADR 0012). Defaulted here as well, since a missing setting would
    /// otherwise send one every second.
    /// </summary>
    public int KeepAliveSeconds { get; set; } = 10;

    /// <summary>
    /// The allow-list: the only sites a source link may point to, path included. Reuters and AP
    /// are never on it: both block Anthropic's crawler, and the Claude API refuses a request that
    /// names either (ADR 0012).
    /// </summary>
    public string[] Sources { get; set; } = [];

    /// <summary>Absent means unset or blank, as for the market-data settings.</summary>
    public bool IsConfigured => !string.IsNullOrWhiteSpace(ApiKey);
}
