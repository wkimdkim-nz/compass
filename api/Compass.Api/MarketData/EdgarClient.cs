using System.Net;
using System.Text.Json;
using Microsoft.Extensions.Options;

namespace Compass.Api.MarketData;

/// <summary>
/// The two SEC EDGAR documents the fundamentals source reads (ADR 0010), fetched and parsed and
/// nothing more: no cache and no normalisation, which belong to the fundamentals source and
/// the lookup, and to <see cref="EdgarNormaliser"/>. A failure, a document that cannot be read
/// included, is thrown as <see cref="HttpRequestException"/> for the caller to report as an
/// outage; EDGAR's body is never passed upward.
/// </summary>
public sealed class EdgarClient(HttpClient http)
{
    // Two hosts, so no base address: the ticker file is on www, the XBRL API on data.
    private const string TickerFileUrl = "https://www.sec.gov/files/company_tickers.json";

    private static string CompanyFactsUrl(long cik) => $"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:D10}.json";

    public Task<EdgarTickerMap> GetTickerMapAsync(CancellationToken cancellationToken) =>
        WithinTimeout(async () => Read(await http.GetStringAsync(TickerFileUrl, cancellationToken), EdgarTickerMap.Parse));

    /// <summary>Null when EDGAR holds no XBRL facts for the company, which it answers with a 404.</summary>
    public Task<CompanyFacts?> GetCompanyFactsAsync(long cik, CancellationToken cancellationToken) =>
        WithinTimeout(async () =>
        {
            using var response = await http.GetAsync(CompanyFactsUrl(cik), cancellationToken);
            if (response.StatusCode == HttpStatusCode.NotFound) return null;

            response.EnsureSuccessStatusCode();
            return Read(await response.Content.ReadAsStringAsync(cancellationToken), CompanyFacts.Parse);
        });

    /// <summary>
    /// HttpClient reports its own timeout as a cancellation, which a caller would take for its own
    /// request being abandoned; EDGAR being too slow is an outage like any other.
    /// </summary>
    private static async Task<T> WithinTimeout<T>(Func<Task<T>> request)
    {
        try
        {
            return await request();
        }
        catch (TaskCanceledException timedOut) when (timedOut.InnerException is TimeoutException)
        {
            throw new HttpRequestException("SEC EDGAR did not answer in time.", timedOut);
        }
    }

    private static T Read<T>(string json, Func<string, T> parse)
    {
        try
        {
            return parse(json);
        }
        catch (JsonException unreadable)
        {
            throw new HttpRequestException("SEC EDGAR answered with a document that could not be read.", unreadable);
        }
    }
}

public static class EdgarClientRegistration
{
    /// <summary>
    /// Registers <see cref="EdgarClient"/> with the User-Agent EDGAR insists on: it refuses any
    /// request that does not declare a contact address, and that address is
    /// <see cref="EdgarOptions.ContactEmail"/>, from configuration and never from source.
    /// </summary>
    public static IHttpClientBuilder AddEdgarClient(this IServiceCollection services) =>
        services
            .AddHttpClient<EdgarClient>((provider, http) =>
            {
                var options = provider.GetRequiredService<IOptions<EdgarOptions>>().Value;
                http.Timeout = options.Timeout;
                var contact = options.ContactEmail;
                // The SEC's documented format is "name contact@address". An address is not a valid
                // product token, so the header is set without the validation that would reject it.
                http.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", $"Compass {contact}");
            })
            // A companyfacts document is several megabytes, and a fifteenth of that gzipped.
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AutomaticDecompression = DecompressionMethods.All });
}
