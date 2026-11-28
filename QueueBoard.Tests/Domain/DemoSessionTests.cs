using QueueBoard.Api.Domain;
using QueueBoard.Tests.TestSupport;

namespace QueueBoard.Tests.Domain;

/// <summary>
/// The demo session id lets a client notice that the shared demo was reset: it is created with the queue, replaced on
/// every reset, and left untouched by issuing tickets and by refused requests.
/// </summary>
public class DemoSessionTests
{
    [Fact]
    public void Demo_session_id_is_opaque_hex_and_differs_between_queue_instances()
    {
        var first = new QueueService(WindowConfiguration.Default).GetSnapshot().DemoSessionId;
        var second = new QueueService(WindowConfiguration.Default).GetSnapshot().DemoSessionId;

        Assert.Matches(SnapshotAssert.DemoSessionIdPattern, first);
        Assert.Matches(SnapshotAssert.DemoSessionIdPattern, second);
        Assert.NotEqual(first, second);
    }

    [Fact]
    public void Demo_session_id_stays_the_same_across_issues()
    {
        var service = new QueueService(WindowConfiguration.Default);
        var id = service.GetSnapshot().DemoSessionId;

        foreach (var type in StrategyComparison.ParseOrder("FRFRRF"))
        {
            var issued = Assert.IsType<TicketIssued>(service.Issue(type));
            Assert.Equal(id, issued.Queue.DemoSessionId);
            Assert.Equal(id, service.GetSnapshot().DemoSessionId);
        }
    }

    [Fact]
    public void Demo_session_id_is_unchanged_by_demo_limit_refusals()
    {
        var service = new QueueService(WindowConfiguration.Default);
        var id = service.GetSnapshot().DemoSessionId;
        for (var i = 0; i < QueueService.Capacity; i++)
        {
            Assert.IsType<TicketIssued>(service.Issue(ServiceType.Regular));
        }

        var full = DomainJson.Serialize(service.GetSnapshot());

        Assert.Equal(new TicketRejected(IssueError.DemoLimitReached), service.Issue(ServiceType.Currency));
        Assert.Equal(new TicketRejected(IssueError.DemoLimitReached), service.Issue(ServiceType.Regular));

        var after = service.GetSnapshot();
        Assert.Equal(id, after.DemoSessionId);
        Assert.Equal(full, DomainJson.Serialize(after));
    }

    [Fact]
    public void Demo_session_id_is_unchanged_by_no_eligible_window_refusals()
    {
        var service = new QueueService(TestConfigurations.NoCurrencyWindow);
        var before = service.GetSnapshot();

        Assert.Equal(new TicketRejected(IssueError.NoEligibleWindow), service.Issue(ServiceType.Currency));

        var after = service.GetSnapshot();
        Assert.Equal(before.DemoSessionId, after.DemoSessionId);
        Assert.Equal(DomainJson.Serialize(before), DomainJson.Serialize(after));
    }

    [Fact]
    public void Every_reset_starts_a_new_demo_session()
    {
        var service = new QueueService(WindowConfiguration.Default);
        var ids = new List<string> { service.GetSnapshot().DemoSessionId };

        for (var i = 0; i < 10; i++)
        {
            Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));
            var reset = service.Reset();
            Assert.Equal(reset.DemoSessionId, service.GetSnapshot().DemoSessionId);
            ids.Add(reset.DemoSessionId);
        }

        Assert.Equal(ids.Count, ids.Distinct().Count());
        Assert.All(ids, id => Assert.Matches(SnapshotAssert.DemoSessionIdPattern, id));

        // The new session id then stays stable for tickets issued after the reset.
        var next = Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));
        Assert.Equal("B-001", next.Ticket.Number);
        Assert.Equal(ids[^1], next.Queue.DemoSessionId);
    }
}
