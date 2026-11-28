using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using QueueBoard.Api.Domain;
using QueueBoard.Tests.TestSupport;
using static QueueBoard.Tests.TestSupport.HttpHelpers;

namespace QueueBoard.Tests.Http;

public class ComparisonAndHealthApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private const string StandbyOrigin = "https://standby.example";

    private readonly HttpClient _client = factory.CreateClient();

    private static void AssertTotals(ReferenceData.Totals expected, JsonElement actual)
    {
        Assert.Equal(["sumMinutes", "count", "meanSeconds", "maxMinutes"], actual.EnumerateObject().Select(p => p.Name));
        Assert.Equal(expected.Sum, actual.GetProperty("sumMinutes").GetInt32());
        Assert.Equal(expected.Count, actual.GetProperty("count").GetInt32());
        Assert.Equal(expected.MeanSeconds, actual.GetProperty("meanSeconds").GetInt32());
        Assert.Equal(expected.Max, actual.GetProperty("maxMinutes").GetInt32());
    }

    private static void AssertStrategy(
        JsonElement strategy,
        string id,
        Func<ReferenceData.Row, (string Window, int Wait)> pick,
        (ReferenceData.Totals All, ReferenceData.Totals Regular, ReferenceData.Totals Currency) totals)
    {
        Assert.Equal(id, strategy.GetProperty("id").GetString());
        var assignments = strategy.GetProperty("assignments").EnumerateArray().ToArray();
        Assert.Equal(12, assignments.Length);
        for (var i = 0; i < 12; i++)
        {
            var row = ReferenceData.FirstOrder[i];
            var (window, wait) = pick(row);
            Assert.Equal(
                $$"""{"client":"{{row.Client}}","serviceType":"{{row.ServiceType}}","windowId":"{{window}}","waitMinutes":{{wait}}}""",
                assignments[i].GetRawText());
        }

        var t = strategy.GetProperty("totals");
        Assert.Equal(["all", "regular", "currency"], t.EnumerateObject().Select(p => p.Name));
        AssertTotals(totals.All, t.GetProperty("all"));
        AssertTotals(totals.Regular, t.GetProperty("regular"));
        AssertTotals(totals.Currency, t.GetProperty("currency"));
    }

    [Fact]
    [Trait("Spec", "T08")]
    public async Task T08_get_comparison_returns_first_order_values_repeatably_and_leaves_live_queue_untouched()
    {
        await ResetAsync(_client);
        await PostTicketAsync(_client, "Currency");
        await PostTicketAsync(_client, "Regular");
        var queueBefore = await GetQueueRawAsync(_client);

        var response = await _client.GetAsync("/api/comparison");
        var first = await response.Content.ReadAsStringAsync();
        var second = await (await _client.GetAsync("/api/comparison")).Content.ReadAsStringAsync();

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        AssertNoStore(response);
        Assert.Equal(first, second);
        Assert.Equal(queueBefore, await GetQueueRawAsync(_client));

        using var document = JsonDocument.Parse(first);
        var root = document.RootElement;
        Assert.Equal(["simulationStart", "durations", "order", "strategies"], root.EnumerateObject().Select(p => p.Name));
        Assert.Equal("09:00", root.GetProperty("simulationStart").GetString());
        Assert.Equal("""{"Regular":3,"Currency":5}""", root.GetProperty("durations").GetRawText());
        Assert.Equal(
            ["Regular", "Regular", "Regular", "Regular", "Currency", "Regular", "Regular", "Currency", "Regular", "Regular", "Currency", "Currency"],
            root.GetProperty("order").EnumerateArray().Select(e => e.GetString()));
        var strategies = root.GetProperty("strategies").EnumerateArray().ToArray();
        Assert.Equal(2, strategies.Length);
        AssertStrategy(strategies[0], "A", r => (r.WindowA, r.WaitA), ReferenceData.FirstOrderA);
        AssertStrategy(strategies[1], "B", r => (r.WindowB, r.WaitB), ReferenceData.FirstOrderB);
    }

    [Fact]
    [Trait("Spec", "T08")]
    public async Task T08_get_comparison_on_a_clean_board_does_not_create_tickets()
    {
        var initial = await ResetAsync(_client);

        var response = await _client.GetAsync("/api/comparison");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(initial, await GetQueueRawAsync(_client));
    }

    [Fact]
    [Trait("Spec", "T08")]
    public async Task T08_http_comparison_equals_the_pure_domain_function_output()
    {
        var body = await (await _client.GetAsync("/api/comparison")).Content.ReadAsStringAsync();
        var expected = StrategyComparison.Compare(WindowConfiguration.Default, StrategyComparison.ReferenceOrder);

        using var document = JsonDocument.Parse(body);
        Assert.Equal(
            DomainJson.Serialize(expected.Strategies),
            document.RootElement.GetProperty("strategies").GetRawText());
    }

    [Fact]
    public async Task Healthz_returns_ready_and_a_generation_that_survives_reset()
    {
        var response = await _client.GetAsync("/healthz");
        var body = await response.Content.ReadAsStringAsync();

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        AssertNoStore(response);
        using var document = JsonDocument.Parse(body);
        Assert.Equal(["ready", "generation"], document.RootElement.EnumerateObject().Select(p => p.Name));
        Assert.True(document.RootElement.GetProperty("ready").GetBoolean());
        var generation = document.RootElement.GetProperty("generation").GetString();
        Assert.Matches("^[0-9a-f]{32}$", generation);

        await ResetAsync(_client);
        await PostTicketAsync(_client, "Currency");
        await ResetAsync(_client);

        var again = await _client.GetStringAsync("/healthz");
        Assert.Equal(body, again);
    }

    [Fact]
    public async Task Without_standby_origin_configured_no_cors_headers_are_sent()
    {
        foreach (var path in new[] { "/healthz", "/api/queue" })
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            request.Headers.Add("Origin", StandbyOrigin);

            var response = await _client.SendAsync(request);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.False(response.Headers.Contains("Access-Control-Allow-Origin"), path);
        }
    }

    [Fact]
    public async Task Standby_origin_gets_cors_only_on_healthz_and_only_for_the_exact_origin()
    {
        await using var standby = factory.WithStandbyOrigin(StandbyOrigin);
        using var client = standby.CreateClient();

        var health = await SendWithOrigin(client, "/healthz", StandbyOrigin);
        Assert.Equal(HttpStatusCode.OK, health.StatusCode);
        Assert.Equal([StandbyOrigin], health.Headers.GetValues("Access-Control-Allow-Origin"));
        Assert.False(health.Headers.Contains("Access-Control-Allow-Credentials"));
        AssertNoStore(health);

        foreach (var path in new[] { "/api/queue", "/api/comparison" })
        {
            var api = await SendWithOrigin(client, path, StandbyOrigin);
            Assert.Equal(HttpStatusCode.OK, api.StatusCode);
            Assert.False(api.Headers.Contains("Access-Control-Allow-Origin"), path);
        }

        foreach (var other in new[] { "https://other.example", "http://standby.example", "https://standby.example.evil", "null" })
        {
            var foreign = await SendWithOrigin(client, "/healthz", other);
            Assert.Equal(HttpStatusCode.OK, foreign.StatusCode);
            Assert.False(foreign.Headers.Contains("Access-Control-Allow-Origin"), other);
        }
    }

    [Fact]
    public async Task Index_html_is_served_with_no_cache_while_hashed_assets_may_be_cached()
    {
        var webRoot = Path.Combine(AppContext.BaseDirectory, "TestWebRoot");
        Assert.True(File.Exists(Path.Combine(webRoot, "index.html")));
        await using var withStatic = factory.WithWebRoot(webRoot);
        using var client = withStatic.CreateClient();

        var root = await client.GetAsync("/");
        var index = await client.GetAsync("/index.html");
        var asset = await client.GetAsync("/assets/app-test1234.js");
        var missing = await client.GetAsync("/assets/missing.js");
        var api = await client.GetAsync("/api/nope");

        Assert.Equal(HttpStatusCode.OK, root.StatusCode);
        Assert.Contains("static fixture", await root.Content.ReadAsStringAsync());
        Assert.True(root.Headers.CacheControl?.NoCache == true, $"/ Cache-Control: '{root.Headers.CacheControl}'");
        Assert.True(index.Headers.CacheControl?.NoCache == true, $"/index.html Cache-Control: '{index.Headers.CacheControl}'");
        Assert.Equal(HttpStatusCode.OK, asset.StatusCode);
        Assert.NotEqual(true, asset.Headers.CacheControl?.NoCache);
        Assert.NotEqual(true, asset.Headers.CacheControl?.NoStore);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, api.StatusCode);
    }

    private static async Task<HttpResponseMessage> SendWithOrigin(HttpClient client, string path, string origin)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Add("Origin", origin);
        return await client.SendAsync(request);
    }
}
