namespace Compass.Api.Ai;

/// <summary>
/// The sites a Rationale may link to (ADR 0012), from configuration. An entry is a domain, which
/// admits it and its subdomains, optionally with a path, which admits only the pages under it:
/// <c>fool.com/earnings/call-transcripts</c> admits Motley Fool transcripts and nothing else there.
/// </summary>
public sealed class AllowedSources(IEnumerable<string> entries)
{
    private readonly (string Domain, string Path)[] _entries =
    [
        .. entries.Select(entry =>
        {
            var slash = entry.IndexOf('/');
            return slash < 0 ? (entry, "") : (entry[..slash], entry[slash..].TrimEnd('/'));
        }),
    ];

    public bool Admits(string link) =>
        Uri.TryCreate(link, UriKind.Absolute, out var uri)
        && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
        && _entries.Any(entry => OnDomain(uri.Host, entry.Domain) && UnderPath(uri.AbsolutePath, entry.Path));

    private static bool OnDomain(string host, string domain) =>
        host.Equals(domain, StringComparison.OrdinalIgnoreCase)
        || host.EndsWith("." + domain, StringComparison.OrdinalIgnoreCase);

    private static bool UnderPath(string path, string prefix) =>
        prefix.Length == 0
        || path.Equals(prefix, StringComparison.Ordinal)
        || path.StartsWith(prefix + "/", StringComparison.Ordinal);
}
