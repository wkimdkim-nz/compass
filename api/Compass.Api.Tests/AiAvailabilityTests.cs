using System.Net;
using Compass.Api.Ai;
using Compass.Api.Data;
using Compass.Api.MarketData;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace Compass.Api.Tests;

/// <summary>
/// The AI availability read through the HTTP seam (ADR 0012): whether Suggest and Review can run
/// for this Company and this caller, worked out with no call to the AI model.
/// </summary>
public class AiAvailabilityTests(CompassApiFactory factory) : IClassFixture<CompassApiFactory>
{
    [Fact]
    public async Task An_unauthenticated_read_is_a_401()
    {
        var response = await factory.CreateAnonymousClient().GetAsync("/api/ai/AAPL/availability");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task With_no_claude_key_the_api_starts_and_reports_the_feature_as_not_configured()
    {
        var client = factory.CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var response = await client.GetAsync("/api/ai/AAPL/availability");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.False((await response.Body()).GetProperty("configured").GetBoolean());
    }

    [Fact]
    public async Task With_a_claude_key_the_feature_is_configured()
    {
        var client = factory
            .WithWebHostBuilder(builder => builder.UseSetting(ClaudeOptions.ApiKeySetting, "not-a-real-key"))
            .CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var body = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();

        Assert.True(body.GetProperty("configured").GetBoolean());
    }

    [Fact]
    public void With_no_claude_key_nothing_stands_behind_the_ai_model_port()
    {
        Assert.Null(factory.Services.GetService<IAiModel>());
    }

    [Fact]
    public void With_a_claude_key_claude_stands_behind_the_ai_model_port()
    {
        var app = factory.WithWebHostBuilder(builder => builder.UseSetting(ClaudeOptions.ApiKeySetting, "not-a-real-key"));

        Assert.IsType<ClaudeModel>(app.Services.GetService<IAiModel>());
    }

    [Fact]
    public void The_shipped_allow_list_never_names_reuters_or_ap()
    {
        // Both block Anthropic's crawler, and the Claude API refuses a request that names either (ADR 0012).
        var sources = factory.Services.GetRequiredService<IOptions<ClaudeOptions>>().Value.Sources;

        Assert.NotEmpty(sources);
        Assert.DoesNotContain(sources, source => source.Contains("reuters.com") || source.Contains("apnews.com"));
    }

    [Fact]
    public async Task A_resolved_company_is_eligible_even_when_only_its_quote_failed()
    {
        var client = factory
            .WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.UseQuote(new FailingQuote())))
            .CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var body = await (await client.GetAsync("/api/ai/aapl/availability")).Body();

        Assert.True(body.GetProperty("eligible").GetBoolean());
    }

    [Theory]
    [InlineData("NOSUCH")] // Unknown to the SEC: the lookup's 404.
    [InlineData("TSM")] // A filer Compass cannot read: the lookup's 422.
    public async Task A_ticker_the_lookup_does_not_resolve_is_not_eligible(string ticker)
    {
        var client = factory.CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var response = await client.GetAsync($"/api/ai/{ticker}/availability");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.False((await response.Body()).GetProperty("eligible").GetBoolean());
    }

    [Fact]
    public async Task A_company_is_not_eligible_while_the_fundamentals_source_is_down()
    {
        var client = factory
            .WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.UseFundamentals(new FailingFundamentals())))
            .CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var body = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();

        Assert.False(body.GetProperty("eligible").GetBoolean());
    }

    /// <summary>12:30 in Auckland on 10 December is still 9 December in UTC, and the day turns at UTC midnight.</summary>
    [Fact]
    public async Task A_user_with_no_usage_has_the_daily_limit_left_until_the_next_utc_midnight()
    {
        var clock = new ManualClock(new DateTimeOffset(2026, 12, 10, 12, 30, 0, TimeSpan.FromHours(13)));
        var client = factory
            .WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.UseClock(clock)))
            .CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var body = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();

        Assert.Equal(10, body.GetProperty("dailyLimit").GetInt32());
        Assert.Equal(10, body.GetProperty("remaining").GetInt32());
        Assert.Equal(new DateTimeOffset(2026, 12, 10, 0, 0, 0, TimeSpan.Zero), body.GetProperty("resetsAt").GetDateTimeOffset());
    }

    [Fact]
    public async Task Only_the_callers_own_requests_today_count_against_them()
    {
        var clock = new ManualClock(new DateTimeOffset(2026, 12, 9, 23, 59, 0, TimeSpan.Zero));
        var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.UseClock(clock)));
        var alice = host.CreateBrowserLikeClient();
        var bob = host.CreateBrowserLikeClient();
        var aliceId = (await alice.RegisterNewUser()).Id;
        var bobId = (await bob.RegisterNewUser()).Id;
        await PlaceUsage(
            new AiUsage { UserId = aliceId, Day = new DateOnly(2026, 12, 9), Requests = 3 },
            new AiUsage { UserId = aliceId, Day = new DateOnly(2026, 12, 8), Requests = 10 },
            new AiUsage { UserId = bobId, Day = new DateOnly(2026, 12, 8), Requests = 7 });

        var aliceLeft = (await (await alice.GetAsync("/api/ai/AAPL/availability")).Body()).GetProperty("remaining").GetInt32();
        var bobLeft = (await (await bob.GetAsync("/api/ai/AAPL/availability")).Body()).GetProperty("remaining").GetInt32();

        Assert.Equal((7, 10), (aliceLeft, bobLeft));
    }

    [Fact]
    public async Task Requests_beyond_the_limit_leave_none_rather_than_fewer_than_none()
    {
        var clock = new ManualClock(new DateTimeOffset(2026, 12, 9, 12, 0, 0, TimeSpan.Zero));
        var client = factory
            .WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services.UseClock(clock)))
            .CreateBrowserLikeClient();
        var userId = (await client.RegisterNewUser()).Id;
        await PlaceUsage(new AiUsage { UserId = userId, Day = new DateOnly(2026, 12, 9), Requests = 12 });

        var body = await (await client.GetAsync("/api/ai/AAPL/availability")).Body();

        Assert.Equal(0, body.GetProperty("remaining").GetInt32());
    }

    [Fact]
    public async Task Deleting_a_user_deletes_their_usage()
    {
        var userId = (await factory.CreateBrowserLikeClient().RegisterNewUser()).Id;
        await PlaceUsage(new AiUsage { UserId = userId, Day = new DateOnly(2026, 12, 9), Requests = 1 });

        using var scope = factory.Services.CreateScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
        Assert.True((await users.DeleteAsync((await users.FindByIdAsync(userId.ToString()))!)).Succeeded);

        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.AiUsage.AnyAsync(u => u.UserId == userId));
    }

    private async Task PlaceUsage(params AiUsage[] rows)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        db.AiUsage.AddRange(rows);
        await db.SaveChangesAsync();
    }
}

/// <summary>ADR 0012: unlike the market-data settings, a missing Claude key stops no environment.</summary>
public class AiAvailabilityProductionTests(ProductionCookieTests.ProductionFactory factory)
    : IClassFixture<ProductionCookieTests.ProductionFactory>
{
    [Fact]
    public async Task In_Production_with_no_claude_key_the_api_starts_and_reports_the_feature_as_not_configured()
    {
        var client = factory
            // The lookup's real adapters would reach the network; the stubs answer in their place.
            .WithWebHostBuilder(builder => builder.ConfigureTestServices(services => services
                .UseFundamentals(new StubFundamentalsSource())
                .UseQuote(new StubQuoteSource())))
            // Production's session cookie is Secure, so a client keeps it only over HTTPS.
            .CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), HandleCookies = true });
        await client.RegisterNewUser();

        var response = await client.GetAsync("/api/ai/AAPL/availability");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.False((await response.Body()).GetProperty("configured").GetBoolean());
    }
}
