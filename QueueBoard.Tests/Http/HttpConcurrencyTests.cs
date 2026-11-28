using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using QueueBoard.Api.Domain;
using QueueBoard.Tests.Domain;
using QueueBoard.Tests.TestSupport;
using static QueueBoard.Tests.TestSupport.HttpHelpers;

namespace QueueBoard.Tests.Http;

/// <summary>T06 over HTTP: 50 requests held behind one gate and released together.</summary>
public class HttpConcurrencyTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly HttpClient _client = factory.CreateClient();

    private async Task<(HttpStatusCode Status, string Body)[]> PostAllAtOnceAsync(IReadOnlyList<string> serviceTypes)
    {
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var tasks = serviceTypes.Select(async serviceType =>
        {
            await gate.Task;
            var (status, body, _) = await PostTicketAsync(_client, serviceType);
            return (status, body);
        }).ToArray();

        gate.SetResult();
        return await Task.WhenAll(tasks);
    }

    private static QueueSnapshot ToSnapshot(string json)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        var windows = root.GetProperty("windows").EnumerateArray().Select(w => new WindowState(
            w.GetProperty("id").GetString()!,
            [.. w.GetProperty("serviceTypes").EnumerateArray().Select(s => Enum.Parse<ServiceType>(s.GetString()!))],
            w.GetProperty("currentOperationRemainingMinutes").GetInt32(),
            w.GetProperty("nextAvailableWaitMinutes").GetInt32(),
            w.GetProperty("waitingTicketCount").GetInt32()));
        var tickets = root.GetProperty("tickets").EnumerateArray().Select(t => new Ticket(
            t.GetProperty("number").GetString()!,
            Enum.Parse<ServiceType>(t.GetProperty("serviceType").GetString()!),
            t.GetProperty("windowId").GetString()!,
            t.GetProperty("estimatedWaitMinutes").GetInt32(),
            t.GetProperty("estimatedStartAt").GetString()!,
            Enum.Parse<TicketStatus>(t.GetProperty("status").GetString()!)));
        return new QueueSnapshot(
            root.GetProperty("now").GetString()!,
            root.GetProperty("demoSessionId").GetString()!,
            [.. windows],
            [.. tickets]);
    }

    [Fact]
    [Trait("Spec", "T06")]
    public async Task T06_fifty_simultaneous_http_requests_get_B001_to_B050_and_replay_identically()
    {
        await ResetAsync(_client);
        var types = Enumerable.Range(0, 50).Select(i => i % 2 == 0 ? "Regular" : "Currency").ToArray();

        var results = await PostAllAtOnceAsync(types);

        Assert.All(results, r => Assert.Equal(HttpStatusCode.Created, r.Status));
        var responseTickets = results.Select(r => TicketTuple(Ticket(r.Body))).ToList();
        Assert.Equal(
            Enumerable.Range(1, 50).Select(QueueService.FormatNumber),
            responseTickets.Select(t => t.Number).Order(StringComparer.Ordinal));
        Assert.Equal(25, responseTickets.Count(t => t.ServiceType == "Currency"));

        var snapshot = ToSnapshot(await GetQueueRawAsync(_client));
        Assert.Equal(50, snapshot.Tickets.Length);
        SnapshotAssert.Consistent(snapshot, WindowConfiguration.Default);

        // Every 201 response matches the final record for that number.
        var byNumber = snapshot.Tickets.ToDictionary(t => t.Number);
        foreach (var t in responseTickets)
        {
            var stored = byNumber[t.Number];
            Assert.Equal(t, (stored.Number, stored.ServiceType.ToString(), stored.WindowId, stored.EstimatedWaitMinutes,
                stored.EstimatedStartAt, stored.Status.ToString()));
        }

        ConcurrencyTests.AssertSequentialReplayMatches(snapshot);
        Assert.Equal(24 + (25 * 3) + (25 * 5), SnapshotAssert.Loads(snapshot).Sum());
    }

    [Fact]
    [Trait("Spec", "T06")]
    public async Task T06_fifty_simultaneous_http_currency_requests_split_between_01_and_04()
    {
        await ResetAsync(_client);

        var results = await PostAllAtOnceAsync(Enumerable.Repeat("Currency", 50).ToArray());

        Assert.All(results, r => Assert.Equal(HttpStatusCode.Created, r.Status));
        var snapshot = ToSnapshot(await GetQueueRawAsync(_client));
        Assert.Equal(25, snapshot.Tickets.Count(t => t.WindowId == "01"));
        Assert.Equal(25, snapshot.Tickets.Count(t => t.WindowId == "04"));
        Assert.Equal([127, 4, 5, 131, 7], SnapshotAssert.Loads(snapshot));
        SnapshotAssert.Consistent(snapshot, WindowConfiguration.Default);
    }
}
