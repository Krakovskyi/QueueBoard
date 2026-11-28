using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace QueueBoard.Tests.TestSupport;

public static class HttpHelpers
{
    public static HttpContent Body(string text, string? contentType = "application/json")
    {
        var content = new ByteArrayContent(Encoding.UTF8.GetBytes(text));
        if (contentType is not null)
        {
            content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
        }

        return content;
    }

    public static async Task<(HttpStatusCode Status, string Body, HttpResponseMessage Response)> PostAsync(
        HttpClient client, string path, HttpContent? content)
    {
        var response = await client.PostAsync(path, content);
        return (response.StatusCode, await response.Content.ReadAsStringAsync(), response);
    }

    public static Task<(HttpStatusCode Status, string Body, HttpResponseMessage Response)> PostTicketAsync(
        HttpClient client, string serviceType) =>
        PostAsync(client, "/api/tickets", Body($"{{\"serviceType\":\"{serviceType}\"}}"));

    public static async Task<string> GetQueueRawAsync(HttpClient client)
    {
        var response = await client.GetAsync("/api/queue");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsStringAsync();
    }

    public static async Task<string> ResetAsync(HttpClient client)
    {
        var response = await client.PostAsync("/api/demo/reset", null);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsStringAsync();
    }

    /// <summary>Asserts an error body is exactly <c>{"code":...,"message":...}</c>.</summary>
    public static void AssertError(string body, string code, string message)
    {
        using var document = JsonDocument.Parse(body);
        var root = document.RootElement;
        Assert.Equal(JsonValueKind.Object, root.ValueKind);
        Assert.Equal(["code", "message"], root.EnumerateObject().Select(p => p.Name));
        Assert.Equal(code, root.GetProperty("code").GetString());
        Assert.Equal(message, root.GetProperty("message").GetString());
    }

    public static void AssertNoStore(HttpResponseMessage response)
    {
        Assert.True(response.Headers.CacheControl?.NoStore == true,
            $"Expected Cache-Control: no-store, got '{response.Headers.CacheControl}'");
    }

    /// <summary>The <c>demoSessionId</c> of a snapshot body, or of the <c>queue</c> inside a 201 body.</summary>
    public static string SessionId(string body)
    {
        using var document = JsonDocument.Parse(body);
        var root = document.RootElement;
        var snapshot = root.TryGetProperty("queue", out var queue) ? queue : root;
        return snapshot.GetProperty("demoSessionId").GetString()!;
    }

    /// <summary>A snapshot body with <c>demoSessionId</c> blanked, for comparisons across a reset.</summary>
    public static string WithoutSessionId(string snapshotBody)
    {
        var id = SessionId(snapshotBody);
        var marker = $"\"demoSessionId\":\"{id}\"";
        Assert.Equal(1, snapshotBody.Split(marker).Length - 1);
        return snapshotBody.Replace(marker, "\"demoSessionId\":\"\"", StringComparison.Ordinal);
    }

    public static JsonElement Ticket(string issueResponseBody)
    {
        using var document = JsonDocument.Parse(issueResponseBody);
        return document.RootElement.GetProperty("ticket").Clone();
    }

    public static (string Number, string ServiceType, string WindowId, int Wait, string Start, string Status) TicketTuple(JsonElement ticket) =>
        (ticket.GetProperty("number").GetString()!,
         ticket.GetProperty("serviceType").GetString()!,
         ticket.GetProperty("windowId").GetString()!,
         ticket.GetProperty("estimatedWaitMinutes").GetInt32(),
         ticket.GetProperty("estimatedStartAt").GetString()!,
         ticket.GetProperty("status").GetString()!);
}

/// <summary>Request content with no known length, so the server sees a body without Content-Length.</summary>
public sealed class UnknownLengthContent(byte[] bytes) : HttpContent
{
    protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
        stream.WriteAsync(bytes, 0, bytes.Length);

    protected override bool TryComputeLength(out long length)
    {
        length = 0;
        return false;
    }
}
