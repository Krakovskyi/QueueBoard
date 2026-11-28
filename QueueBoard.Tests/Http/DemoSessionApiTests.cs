using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using QueueBoard.Tests.TestSupport;
using static QueueBoard.Tests.TestSupport.HttpHelpers;

namespace QueueBoard.Tests.Http;

/// <summary><c>demoSessionId</c> over HTTP: present in every snapshot, stable until a reset, changed by each reset.</summary>
public class DemoSessionApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task Demo_session_id_is_in_every_snapshot_and_stays_the_same_across_issues()
    {
        var reset = await ResetAsync(_client);
        var id = SessionId(reset);
        Assert.Matches(SnapshotAssert.DemoSessionIdPattern, id);
        Assert.Equal(id, SessionId(await GetQueueRawAsync(_client)));

        foreach (var serviceType in new[] { "Currency", "Regular", "Currency" })
        {
            var (status, body, _) = await PostTicketAsync(_client, serviceType);
            Assert.Equal(HttpStatusCode.Created, status);
            Assert.Equal(id, SessionId(body));

            // The queue returned with the ticket is exactly what the following GET returns.
            using var document = JsonDocument.Parse(body);
            Assert.Equal(document.RootElement.GetProperty("queue").GetRawText(), await GetQueueRawAsync(_client));
        }
    }

    [Fact]
    public async Task Demo_session_id_is_unchanged_by_400_and_413_refusals()
    {
        await ResetAsync(_client);
        await PostTicketAsync(_client, "Currency");
        var before = await GetQueueRawAsync(_client);

        var malformed = await PostAsync(_client, "/api/tickets", Body("[]"));
        var invalid = await PostAsync(_client, "/api/tickets", Body("{\"serviceType\":\"FX\"}"));
        var duplicate = await PostAsync(_client, "/api/tickets", Body("{\"serviceType\":\"Regular\",\"serviceType\":\"Currency\"}"));
        var oversized = await PostAsync(_client, "/api/tickets",
            new ByteArrayContent(Encoding.UTF8.GetBytes("{\"serviceType\":\"Currency\",\"pad\":\"" + new string('x', 5000) + "\"}")));

        Assert.Equal(HttpStatusCode.BadRequest, malformed.Status);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.Status);
        Assert.Equal(HttpStatusCode.BadRequest, duplicate.Status);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, oversized.Status);
        var after = await GetQueueRawAsync(_client);
        Assert.Equal(SessionId(before), SessionId(after));
        Assert.Equal(before, after);
    }

    [Fact]
    public async Task Demo_session_id_is_unchanged_by_409_refusals()
    {
        // no_eligible_window, via an injected configuration without a currency window.
        await using (var noCurrency = factory.WithWindows(TestConfigurations.NoCurrencyWindow))
        {
            using var client = noCurrency.CreateClient();
            var before = await GetQueueRawAsync(client);

            var refused = await PostTicketAsync(client, "Currency");

            Assert.Equal(HttpStatusCode.Conflict, refused.Status);
            var after = await GetQueueRawAsync(client);
            Assert.Equal(SessionId(before), SessionId(after));
            Assert.Equal(before, after);
        }

        // demo_limit_reached, after 200 tickets.
        await ResetAsync(_client);
        for (var i = 0; i < 200; i++)
        {
            Assert.Equal(HttpStatusCode.Created, (await PostTicketAsync(_client, "Regular")).Status);
        }

        var full = await GetQueueRawAsync(_client);
        var limit = await PostTicketAsync(_client, "Currency");

        Assert.Equal(HttpStatusCode.Conflict, limit.Status);
        var afterLimit = await GetQueueRawAsync(_client);
        Assert.Equal(SessionId(full), SessionId(afterLimit));
        Assert.Equal(full, afterLimit);
    }

    [Fact]
    public async Task Demo_session_id_changes_after_every_reset_and_is_not_the_healthz_generation()
    {
        var ids = new List<string> { SessionId(await GetQueueRawAsync(_client)) };
        for (var i = 0; i < 3; i++)
        {
            await PostTicketAsync(_client, "Currency");
            var reset = await ResetAsync(_client);
            Assert.Equal(reset, await GetQueueRawAsync(_client));
            ids.Add(SessionId(reset));
        }

        Assert.Equal(ids.Count, ids.Distinct().Count());

        using var health = JsonDocument.Parse(await _client.GetStringAsync("/healthz"));
        var generation = health.RootElement.GetProperty("generation").GetString();
        Assert.DoesNotContain(generation, ids);

        // The process generation, unlike the session id, is not changed by reset.
        await ResetAsync(_client);
        using var healthAfter = JsonDocument.Parse(await _client.GetStringAsync("/healthz"));
        Assert.Equal(generation, healthAfter.RootElement.GetProperty("generation").GetString());
    }
}
