using System.Net;

namespace Compass.Api.Tests;

/// <summary>Deleting one of the caller's projections through the HTTP seam (ADR 0004, amended 2026-12-04).</summary>
public class ProjectionDeleteTests(CompassApiFactory factory) : IClassFixture<CompassApiFactory>
{
    [Fact]
    public async Task Deleting_answers_204_after_which_the_projection_is_neither_read_nor_listed()
    {
        var client = factory.CreateBrowserLikeClient();
        await client.RegisterNewUser();
        await client.Save("AAPL", Projections.PeBase5y("bear"), Projections.PeBase5y("base"));
        await client.Save("MSFT");

        var response = await client.DeleteAsync("/api/projections/AAPL");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/projections/AAPL")).StatusCode);
        var list = (await (await client.GetAsync("/api/projections")).Body()).EnumerateArray();
        Assert.Equal(["MSFT"], list.Select(p => p.GetProperty("ticker").GetString()));
    }

    [Fact]
    public async Task Deleting_a_projection_that_is_not_there_answers_404()
    {
        var client = factory.CreateBrowserLikeClient();
        await client.RegisterNewUser();

        var response = await client.DeleteAsync("/api/projections/AAPL");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("You have no saved projection for AAPL.", (await response.Body()).GetProperty("detail").GetString());
    }

    [Fact]
    public async Task Another_users_projection_answers_404_and_is_left_as_it_was()
    {
        var alice = factory.CreateBrowserLikeClient();
        await alice.RegisterNewUser();
        await alice.Save("AAPL");
        var bob = factory.CreateBrowserLikeClient();
        await bob.RegisterNewUser();

        var response = await bob.DeleteAsync("/api/projections/AAPL");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await alice.GetAsync("/api/projections/AAPL")).StatusCode);
    }

    [Fact]
    public async Task A_ticker_cased_or_punctuated_differently_deletes_the_same_projection()
    {
        var client = factory.CreateBrowserLikeClient();
        await client.RegisterNewUser();
        await client.Save("BRK-B");

        var response = await client.DeleteAsync("/api/projections/brk.b");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/projections/BRK-B")).StatusCode);
    }

    [Fact]
    public async Task The_ticker_can_be_saved_afresh_afterwards_with_none_of_the_old_scenarios()
    {
        var client = factory.CreateBrowserLikeClient();
        await client.RegisterNewUser();
        await client.Save("AAPL", Projections.PeBase5y("bear"), Projections.PeBase5y("base"));
        await client.DeleteAsync("/api/projections/AAPL");

        var created = await client.Save("AAPL", Projections.PeBase5y("bull"));

        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var loaded = await (await client.GetAsync("/api/projections/AAPL")).Body();
        Assert.Equal(["bull"], loaded.GetProperty("scenarios").EnumerateArray().Select(s => s.GetProperty("name").GetString()));
    }

    [Fact]
    public async Task Signed_out_visitors_are_refused_with_401()
    {
        var response = await factory.CreateAnonymousClient().DeleteAsync("/api/projections/AAPL");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Null(response.Headers.Location);
    }

    [Fact]
    public async Task A_DELETE_succeeds_carrying_only_the_session_cookie()
    {
        // As the POST's test in ProjectionTests: the executable record of "no antiforgery" for this verb too.
        var client = factory.CreateBrowserLikeClient();
        var registered = await client.Register(ApiClient.UniqueEmail());
        Assert.Single(registered.Headers.GetValues("Set-Cookie"));
        await client.Save("AAPL");
        Assert.Empty(client.DefaultRequestHeaders);

        var deleted = await client.DeleteAsync("/api/projections/AAPL");

        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
    }
}
