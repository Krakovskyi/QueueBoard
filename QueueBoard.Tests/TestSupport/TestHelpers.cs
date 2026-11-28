using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Unicode;
using QueueBoard.Api.Domain;

namespace QueueBoard.Tests.TestSupport;

public static class TestConfigurations
{
    /// <summary>Fixture without any currency window: currency requests cannot be served.</summary>
    public static WindowConfiguration NoCurrencyWindow { get; } = new(
    [
        new WindowDefinition("01", [ServiceType.Regular], 2),
        new WindowDefinition("02", [ServiceType.Regular], 4),
    ]);
}

public static class DomainJson
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
        Encoder = JavaScriptEncoder.Create(UnicodeRanges.BasicLatin, UnicodeRanges.Cyrillic),
    };

    /// <summary>Serializes the whole value so two snapshots can be compared byte for byte.</summary>
    public static string Serialize<T>(T value) => JsonSerializer.Serialize(value, Options);
}

public static class SnapshotAssert
{
    /// <summary>
    /// A snapshot is internally consistent when numbers run B-001..B-n without gaps, every ticket sits on a window
    /// that supports its service, each ticket's wait equals the window's initial remaining minutes plus the durations
    /// of earlier tickets on that window, and each window's load and count match its listed tickets.
    /// </summary>
    public static void Consistent(QueueSnapshot snapshot, WindowConfiguration configuration)
    {
        Assert.Equal("09:00", snapshot.Now);
        Assert.Matches(DemoSessionIdPattern, snapshot.DemoSessionId);
        Assert.Equal(configuration.Windows.Length, snapshot.Windows.Length);
        Assert.True(snapshot.Tickets.Length <= QueueService.Capacity);

        var running = configuration.Windows.ToDictionary(w => w.Id, w => w.InitialRemainingMinutes);
        var counts = configuration.Windows.ToDictionary(w => w.Id, _ => 0);
        var definitions = configuration.Windows.ToDictionary(w => w.Id);

        for (var i = 0; i < snapshot.Tickets.Length; i++)
        {
            var ticket = snapshot.Tickets[i];
            Assert.Equal(QueueService.FormatNumber(i + 1), ticket.Number);
            Assert.True(definitions.ContainsKey(ticket.WindowId), $"Unknown window {ticket.WindowId}");
            Assert.True(definitions[ticket.WindowId].Supports(ticket.ServiceType),
                $"{ticket.Number} {ticket.ServiceType} assigned to ineligible window {ticket.WindowId}");
            Assert.Equal(running[ticket.WindowId], ticket.EstimatedWaitMinutes);
            Assert.Equal(SimulationClock.FormatAfter(ticket.EstimatedWaitMinutes), ticket.EstimatedStartAt);
            Assert.Equal(TicketStatus.Waiting, ticket.Status);
            running[ticket.WindowId] += ServiceDurations.MinutesFor(ticket.ServiceType);
            counts[ticket.WindowId]++;
        }

        for (var i = 0; i < configuration.Windows.Length; i++)
        {
            var definition = configuration.Windows[i];
            var window = snapshot.Windows[i];
            Assert.Equal(definition.Id, window.Id);
            Assert.Equal(definition.ServiceTypes.ToArray(), window.ServiceTypes.ToArray());
            Assert.Equal(definition.InitialRemainingMinutes, window.CurrentOperationRemainingMinutes);
            Assert.Equal(running[definition.Id], window.NextAvailableWaitMinutes);
            Assert.Equal(counts[definition.Id], window.WaitingTicketCount);
        }
    }

    public static int[] Loads(QueueSnapshot snapshot) =>
        snapshot.Windows.Select(w => w.NextAvailableWaitMinutes).ToArray();

    /// <summary>Opaque demo session id: 8 random bytes as lowercase hex.</summary>
    public const string DemoSessionIdPattern = "^[0-9a-f]{16}$";

    /// <summary>
    /// Compares everything except the demo session id, byte for byte. Use only where the two snapshots legitimately
    /// come from different sessions (a reset in between, or a replay on a fresh service).
    /// </summary>
    public static void SameQueueState(QueueSnapshot expected, QueueSnapshot actual) =>
        Assert.Equal(
            DomainJson.Serialize(expected with { DemoSessionId = "" }),
            DomainJson.Serialize(actual with { DemoSessionId = "" }));
}
