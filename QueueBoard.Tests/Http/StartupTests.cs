using System.Collections.Concurrent;
using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Logging;
using QueueBoard.Tests.TestSupport;

namespace QueueBoard.Tests.Http;

public class StartupTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    [Fact]
    public async Task Missing_index_html_logs_a_build_hint_and_the_api_still_works()
    {
        var logs = new CapturingLoggerProvider();
        // A folder without index.html stands in for a missing React build.
        var webRootWithoutIndex = Path.Combine(AppContext.BaseDirectory, "TestWebRoot", "assets");
        await using var app = factory
            .WithWebRoot(webRootWithoutIndex)
            .WithWebHostBuilder(builder => builder.ConfigureLogging(logging => logging.AddProvider(logs)));
        using var client = app.CreateClient();

        var queue = await client.GetAsync("/api/queue");

        Assert.Equal(HttpStatusCode.OK, queue.StatusCode);
        Assert.Contains(logs.Entries, entry =>
            entry.Level == LogLevel.Warning
            && entry.Message.Contains("wwwroot/index.html", StringComparison.Ordinal)
            && entry.Message.Contains("npm run build --prefix QueueBoard.Web", StringComparison.Ordinal));
    }

    private sealed class CapturingLoggerProvider : ILoggerProvider
    {
        public ConcurrentQueue<(LogLevel Level, string Message)> Entries { get; } = new();

        public ILogger CreateLogger(string categoryName) => new CapturingLogger(Entries);

        public void Dispose()
        {
        }

        private sealed class CapturingLogger(ConcurrentQueue<(LogLevel Level, string Message)> entries) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state)
                where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
                entries.Enqueue((logLevel, formatter(state, exception)));
        }
    }
}
