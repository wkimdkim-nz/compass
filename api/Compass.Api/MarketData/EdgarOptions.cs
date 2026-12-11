namespace Compass.Api.MarketData;

/// <summary>What the fundamentals source needs to reach SEC EDGAR (ADR 0010).</summary>
public sealed class EdgarOptions
{
    public const string SectionName = "Edgar";

    /// <summary>
    /// The configuration key, in every environment. EDGAR needs no key but refuses requests whose
    /// User-Agent carries no contact address; this is that address, and it arrives as the
    /// environment variable <c>Edgar__ContactEmail</c> everywhere. Never from source.
    /// </summary>
    public const string ContactEmailSetting = $"{SectionName}:{nameof(ContactEmail)}";

    public string? ContactEmail { get; set; }

    /// <summary>
    /// How long one request to EDGAR may take, body included, before it counts as EDGAR being down.
    /// A cold lookup makes two of them and one to Finnhub before its first byte, and CloudFront
    /// gives up on a silent origin at 30 seconds, so the three together stay well inside that.
    /// </summary>
    public TimeSpan Timeout { get; set; } = TimeSpan.FromSeconds(8);
}
