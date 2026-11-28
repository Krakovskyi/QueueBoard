using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using QueueBoard.Tests.TestSupport;
using static QueueBoard.Tests.TestSupport.HttpHelpers;

namespace QueueBoard.Tests.Http;

/// <summary>
/// Queue, ticket and reset endpoints over real HTTP (in-memory TestServer). Tests in one class run sequentially and
/// share one app instance, so every test starts with a demo reset.
/// </summary>
public class TicketsApiTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task Get_queue_returns_initial_snapshot_with_documented_shape_and_no_store()
    {
        await ResetAsync(_client);

        var response = await _client.GetAsync("/api/queue");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        AssertNoStore(response);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = document.RootElement;
        Assert.Equal(["now", "demoSessionId", "windows", "tickets"], root.EnumerateObject().Select(p => p.Name));
        Assert.Equal("09:00", root.GetProperty("now").GetString());
        Assert.Matches(SnapshotAssert.DemoSessionIdPattern, root.GetProperty("demoSessionId").GetString());
        Assert.Equal(0, root.GetProperty("tickets").GetArrayLength());
        var windows = root.GetProperty("windows").EnumerateArray().Select(w => w.GetRawText()).ToArray();
        Assert.Equal(
        [
            """{"id":"01","serviceTypes":["Regular","Currency"],"currentOperationRemainingMinutes":2,"nextAvailableWaitMinutes":2,"waitingTicketCount":0}""",
            """{"id":"02","serviceTypes":["Regular"],"currentOperationRemainingMinutes":4,"nextAvailableWaitMinutes":4,"waitingTicketCount":0}""",
            """{"id":"03","serviceTypes":["Regular"],"currentOperationRemainingMinutes":5,"nextAvailableWaitMinutes":5,"waitingTicketCount":0}""",
            """{"id":"04","serviceTypes":["Regular","Currency"],"currentOperationRemainingMinutes":6,"nextAvailableWaitMinutes":6,"waitingTicketCount":0}""",
            """{"id":"05","serviceTypes":["Regular"],"currentOperationRemainingMinutes":7,"nextAvailableWaitMinutes":7,"waitingTicketCount":0}""",
        ], windows);
    }

    [Fact]
    [Trait("Spec", "T02")]
    public async Task T02_post_currency_returns_201_with_ticket_and_queue_including_it()
    {
        await ResetAsync(_client);

        var (status, body, response) = await PostTicketAsync(_client, "Currency");

        Assert.Equal(HttpStatusCode.Created, status);
        AssertNoStore(response);
        using var document = JsonDocument.Parse(body);
        Assert.Equal(["ticket", "queue"], document.RootElement.EnumerateObject().Select(p => p.Name));
        var ticket = document.RootElement.GetProperty("ticket");
        Assert.Equal(
            """{"number":"B-001","serviceType":"Currency","windowId":"01","estimatedWaitMinutes":2,"estimatedStartAt":"09:02","status":"Waiting"}""",
            ticket.GetRawText());
        var queue = document.RootElement.GetProperty("queue");
        Assert.Equal(ticket.GetRawText(), Assert.Single(queue.GetProperty("tickets").EnumerateArray()).GetRawText());
        var window01 = queue.GetProperty("windows")[0];
        Assert.Equal(7, window01.GetProperty("nextAvailableWaitMinutes").GetInt32());
        Assert.Equal(1, window01.GetProperty("waitingTicketCount").GetInt32());
        Assert.Equal(
            [4, 5, 6, 7],
            queue.GetProperty("windows").EnumerateArray().Skip(1).Select(w => w.GetProperty("nextAvailableWaitMinutes").GetInt32()));

        // The snapshot returned with the ticket is exactly what GET returns afterwards.
        Assert.Equal(queue.GetRawText(), await GetQueueRawAsync(_client));
    }

    [Fact]
    [Trait("Spec", "T03")]
    public async Task T03_two_currency_tickets_over_http()
    {
        await ResetAsync(_client);

        var first = await PostTicketAsync(_client, "Currency");
        var second = await PostTicketAsync(_client, "Currency");

        Assert.Equal(("B-001", "Currency", "01", 2, "09:02", "Waiting"), TicketTuple(Ticket(first.Body)));
        Assert.Equal(("B-002", "Currency", "04", 6, "09:06", "Waiting"), TicketTuple(Ticket(second.Body)));
        using var queue = JsonDocument.Parse(await GetQueueRawAsync(_client));
        Assert.Equal(
            [7, 4, 5, 11, 7],
            queue.RootElement.GetProperty("windows").EnumerateArray().Select(w => w.GetProperty("nextAvailableWaitMinutes").GetInt32()));
        Assert.Equal(["B-001", "B-002"],
            queue.RootElement.GetProperty("tickets").EnumerateArray().Select(t => t.GetProperty("number").GetString()));
    }

    [Theory]
    [Trait("Spec", "T05")]
    [MemberData(nameof(InvalidBodies.All), MemberType = typeof(InvalidBodies))]
    public async Task T05_invalid_body_returns_400_exact_code_and_changes_nothing(string body, string expectedCode)
    {
        await ResetAsync(_client);
        var before = await GetQueueRawAsync(_client);

        var (status, responseBody, response) = await PostAsync(_client, "/api/tickets", Body(body));

        Assert.Equal(HttpStatusCode.BadRequest, status);
        AssertNoStore(response);
        AssertError(responseBody, expectedCode,
            expectedCode == InvalidBodies.Malformed ? InvalidBodies.MalformedMessage : InvalidBodies.InvalidServiceTypeMessage);
        Assert.Equal(before, await GetQueueRawAsync(_client));

        var next = await PostTicketAsync(_client, "Currency");
        Assert.Equal(HttpStatusCode.Created, next.Status);
        Assert.Equal("B-001", TicketTuple(Ticket(next.Body)).Number);
    }

    [Fact]
    [Trait("Spec", "T05")]
    public async Task T05_post_without_any_body_is_malformed()
    {
        await ResetAsync(_client);
        var before = await GetQueueRawAsync(_client);

        var (status, body, _) = await PostAsync(_client, "/api/tickets", null);

        Assert.Equal(HttpStatusCode.BadRequest, status);
        AssertError(body, InvalidBodies.Malformed, InvalidBodies.MalformedMessage);
        Assert.Equal(before, await GetQueueRawAsync(_client));
    }

    [Fact]
    [Trait("Spec", "T05")]
    public async Task T05_invalid_utf8_body_is_malformed()
    {
        await ResetAsync(_client);
        var before = await GetQueueRawAsync(_client);
        byte[] bytes = [(byte)'{', (byte)'"', 0xC3, 0x28, (byte)'"', (byte)':', (byte)'1', (byte)'}'];

        var (status, body, _) = await PostAsync(_client, "/api/tickets", new ByteArrayContent(bytes));

        Assert.Equal(HttpStatusCode.BadRequest, status);
        AssertError(body, InvalidBodies.Malformed, InvalidBodies.MalformedMessage);
        Assert.Equal(before, await GetQueueRawAsync(_client));
    }

    [Theory]
    [Trait("Spec", "T05")]
    [InlineData(null)]
    [InlineData("text/plain")]
    [InlineData("application/x-www-form-urlencoded")]
    [InlineData("application/json; charset=utf-8")]
    public async Task T05_content_type_does_not_decide_validity(string? contentType)
    {
        await ResetAsync(_client);

        var (status, body, _) = await PostAsync(_client, "/api/tickets", Body("{\"serviceType\":\"Regular\"}", contentType));

        Assert.Equal(HttpStatusCode.Created, status);
        Assert.Equal(("B-001", "Regular", "01", 2, "09:02", "Waiting"), TicketTuple(Ticket(body)));
    }

    [Fact]
    [Trait("Spec", "T05")]
    public async Task T05_extra_window_id_is_ignored_and_the_real_allocator_decides()
    {
        await ResetAsync(_client);

        var regular = await PostAsync(_client, "/api/tickets", Body("{\"serviceType\":\"Regular\",\"windowId\":\"05\"}"));
        var currency = await PostAsync(_client, "/api/tickets", Body("{\"windowId\":\"02\",\"serviceType\":\"Currency\"}"));

        Assert.Equal(HttpStatusCode.Created, regular.Status);
        Assert.Equal(("B-001", "Regular", "01", 2, "09:02", "Waiting"), TicketTuple(Ticket(regular.Body)));
        Assert.Equal(HttpStatusCode.Created, currency.Status);
        Assert.Equal(("B-002", "Currency", "01", 5, "09:05", "Waiting"), TicketTuple(Ticket(currency.Body)));
    }

    public static TheoryData<string, int, bool> OversizedBodies => new()
    {
        { "declared Content-Length just over the limit", 4097, true },
        { "large declared Content-Length", 100_000, true },
        { "no Content-Length, actual bytes over the limit", 4097, false },
        { "no Content-Length, many bytes", 50_000, false },
    };

    [Theory]
    [Trait("Spec", "T05")]
    [MemberData(nameof(OversizedBodies))]
    public async Task T05_oversized_body_returns_413_and_changes_nothing(string scenario, int size, bool withLength)
    {
        Assert.NotEmpty(scenario);
        await ResetAsync(_client);
        var before = await GetQueueRawAsync(_client);
        var bytes = PaddedValidBody(size);
        HttpContent content = withLength ? new ByteArrayContent(bytes) : new UnknownLengthContent(bytes);

        var (status, body, response) = await PostAsync(_client, "/api/tickets", content);

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, status);
        AssertNoStore(response);
        AssertError(body, "payload_too_large", "Запит завеликий.");
        Assert.Equal(before, await GetQueueRawAsync(_client));
        var next = await PostTicketAsync(_client, "Currency");
        Assert.Equal("B-001", TicketTuple(Ticket(next.Body)).Number);
    }

    [Theory]
    [Trait("Spec", "T05")]
    [InlineData(true)]
    [InlineData(false)]
    public async Task T05_body_of_exactly_4096_bytes_is_accepted(bool withLength)
    {
        await ResetAsync(_client);
        var bytes = PaddedValidBody(4096);
        HttpContent content = withLength ? new ByteArrayContent(bytes) : new UnknownLengthContent(bytes);

        var (status, body, _) = await PostAsync(_client, "/api/tickets", content);

        Assert.Equal(HttpStatusCode.Created, status);
        Assert.Equal("B-001", TicketTuple(Ticket(body)).Number);
    }

    [Fact]
    [Trait("Spec", "T05")]
    public async Task T05_capacity_200_then_201st_returns_409_and_snapshot_is_byte_identical()
    {
        await ResetAsync(_client);

        string lastBody = "";
        for (var i = 0; i < 200; i++)
        {
            var (status, body, _) = await PostTicketAsync(_client, "Currency");
            Assert.Equal(HttpStatusCode.Created, status);
            lastBody = body;
        }

        Assert.Equal(("B-200", "Currency", "04", 501, "17:21", "Waiting"), TicketTuple(Ticket(lastBody)));
        var before = await GetQueueRawAsync(_client);

        var rejected = await PostTicketAsync(_client, "Currency");
        var rejectedRegular = await PostTicketAsync(_client, "Regular");

        Assert.Equal(HttpStatusCode.Conflict, rejected.Status);
        AssertNoStore(rejected.Response);
        AssertError(rejected.Body, "demo_limit_reached", "Демо заповнене. Скиньте демо.");
        Assert.Equal(HttpStatusCode.Conflict, rejectedRegular.Status);
        AssertError(rejectedRegular.Body, "demo_limit_reached", "Демо заповнене. Скиньте демо.");
        Assert.Equal(before, await GetQueueRawAsync(_client));

        await ResetAsync(_client);
        var next = await PostTicketAsync(_client, "Currency");
        Assert.Equal(("B-001", "Currency", "01", 2, "09:02", "Waiting"), TicketTuple(Ticket(next.Body)));
    }

    [Fact]
    [Trait("Spec", "T05")]
    public async Task T05_injected_configuration_without_currency_window_returns_409_no_eligible_window()
    {
        await using var noCurrency = factory.WithWindows(TestConfigurations.NoCurrencyWindow);
        using var client = noCurrency.CreateClient();
        var before = await GetQueueRawAsync(client);
        using (var initial = JsonDocument.Parse(before))
        {
            Assert.Equal(2, initial.RootElement.GetProperty("windows").GetArrayLength());
        }

        var (status, body, response) = await PostTicketAsync(client, "Currency");

        Assert.Equal(HttpStatusCode.Conflict, status);
        AssertNoStore(response);
        AssertError(body, "no_eligible_window", "Немає придатного вікна для цієї послуги.");
        Assert.Equal(before, await GetQueueRawAsync(client));
        var regular = await PostTicketAsync(client, "Regular");
        Assert.Equal(HttpStatusCode.Created, regular.Status);
        Assert.Equal(("B-001", "Regular", "01", 2, "09:02", "Waiting"), TicketTuple(Ticket(regular.Body)));
    }

    [Fact]
    [Trait("Spec", "T07")]
    public async Task T07_reset_after_two_currency_returns_initial_snapshot_and_next_is_B001()
    {
        var initial = await ResetAsync(_client);
        await PostTicketAsync(_client, "Currency");
        await PostTicketAsync(_client, "Currency");

        var response = await _client.PostAsync("/api/demo/reset", Body("{\"ignored\":true}"));
        var reset = await response.Content.ReadAsStringAsync();

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        AssertNoStore(response);
        Assert.Equal(WithoutSessionId(initial), WithoutSessionId(reset));
        Assert.NotEqual(SessionId(initial), SessionId(reset));
        Assert.Equal(reset, await GetQueueRawAsync(_client));
        using (var document = JsonDocument.Parse(reset))
        {
            Assert.Equal(
                ReferenceData.InitialLoads,
                document.RootElement.GetProperty("windows").EnumerateArray().Select(w => w.GetProperty("nextAvailableWaitMinutes").GetInt32()));
            Assert.Equal(0, document.RootElement.GetProperty("tickets").GetArrayLength());
        }

        var next = await PostTicketAsync(_client, "Currency");
        Assert.Equal(("B-001", "Currency", "01", 2, "09:02", "Waiting"), TicketTuple(Ticket(next.Body)));
    }

    [Theory]
    [InlineData("/api/nope")]
    [InlineData("/api")]
    [InlineData("/api/queue/extra")]
    [InlineData("/no-such-page")]
    public async Task Unknown_paths_return_404_without_spa_fallback(string path)
    {
        var response = await _client.GetAsync(path);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.DoesNotContain("<html", await response.Content.ReadAsStringAsync(), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Unknown_api_path_still_carries_no_store()
    {
        var response = await _client.PostAsync("/api/nope", Body("{}"));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        AssertNoStore(response);
    }

    private static byte[] PaddedValidBody(int size)
    {
        const string prefix = "{\"serviceType\":\"Currency\",\"pad\":\"";
        const string suffix = "\"}";
        var padding = size - prefix.Length - suffix.Length;
        Assert.True(padding >= 0);
        var bytes = Encoding.UTF8.GetBytes(prefix + new string('x', padding) + suffix);
        Assert.Equal(size, bytes.Length);
        return bytes;
    }
}
