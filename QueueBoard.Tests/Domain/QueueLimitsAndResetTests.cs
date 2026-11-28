using QueueBoard.Api.Domain;
using QueueBoard.Tests.TestSupport;

namespace QueueBoard.Tests.Domain;

public class QueueLimitsAndResetTests
{
    [Fact]
    [Trait("Spec", "T05")]
    public void T05_no_eligible_window_is_refused_without_mutation()
    {
        var service = new QueueService(TestConfigurations.NoCurrencyWindow);
        var before = DomainJson.Serialize(service.GetSnapshot());

        var outcome = service.Issue(ServiceType.Currency);

        Assert.Equal(new TicketRejected(IssueError.NoEligibleWindow), outcome);
        Assert.Equal(before, DomainJson.Serialize(service.GetSnapshot()));

        var next = Assert.IsType<TicketIssued>(service.Issue(ServiceType.Regular));
        Assert.Equal(new Ticket("B-001", ServiceType.Regular, "01", 2, "09:02", TicketStatus.Waiting), next.Ticket);
    }

    [Fact]
    [Trait("Spec", "T05")]
    public void T05_capacity_200_then_201st_is_refused_and_snapshot_is_unchanged()
    {
        var service = new QueueService(WindowConfiguration.Default);

        TicketIssued? last = null;
        for (var i = 0; i < QueueService.Capacity; i++)
        {
            last = Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));
        }

        Assert.NotNull(last);
        Assert.Equal(new Ticket("B-200", ServiceType.Currency, "04", 501, "17:21", TicketStatus.Waiting), last.Ticket);
        var full = service.GetSnapshot();
        Assert.Equal(200, full.Tickets.Length);
        Assert.Equal(501, full.Tickets.Max(t => t.EstimatedWaitMinutes));
        SnapshotAssert.Consistent(full, WindowConfiguration.Default);
        var before = DomainJson.Serialize(full);

        Assert.Equal(new TicketRejected(IssueError.DemoLimitReached), service.Issue(ServiceType.Currency));
        Assert.Equal(new TicketRejected(IssueError.DemoLimitReached), service.Issue(ServiceType.Regular));

        Assert.Equal(before, DomainJson.Serialize(service.GetSnapshot()));

        service.Reset();
        var afterReset = Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));
        Assert.Equal(new Ticket("B-001", ServiceType.Currency, "01", 2, "09:02", TicketStatus.Waiting), afterReset.Ticket);
    }

    [Fact]
    [Trait("Spec", "T07")]
    public void T07_reset_after_two_currency_restores_initial_state_and_numbering()
    {
        var service = new QueueService(WindowConfiguration.Default);
        var initial = service.GetSnapshot();
        Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));
        Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));

        var reset = service.Reset();

        Assert.Equal(ReferenceData.InitialLoads, SnapshotAssert.Loads(reset));
        Assert.All(reset.Windows, w => Assert.Equal(0, w.WaitingTicketCount));
        Assert.Empty(reset.Tickets);
        SnapshotAssert.SameQueueState(initial, reset);
        Assert.NotEqual(initial.DemoSessionId, reset.DemoSessionId);
        Assert.Equal(DomainJson.Serialize(reset), DomainJson.Serialize(service.GetSnapshot()));

        var next = Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));
        Assert.Equal(new Ticket("B-001", ServiceType.Currency, "01", 2, "09:02", TicketStatus.Waiting), next.Ticket);
    }

    [Fact]
    public void Unknown_enum_value_is_rejected_before_touching_state()
    {
        var service = new QueueService(WindowConfiguration.Default);
        var before = DomainJson.Serialize(service.GetSnapshot());

        Assert.Throws<ArgumentOutOfRangeException>(() => service.Issue((ServiceType)42));

        Assert.Equal(before, DomainJson.Serialize(service.GetSnapshot()));
    }

    [Fact]
    public void Window_configuration_rejects_invalid_definitions()
    {
        Assert.Throws<ArgumentException>(() => new WindowConfiguration([]));
        Assert.Throws<ArgumentException>(() => new WindowConfiguration(
            [new WindowDefinition("01", [ServiceType.Regular], 1), new WindowDefinition("1", [ServiceType.Regular], 1)]));
        Assert.Throws<ArgumentException>(() => new WindowDefinition("A1", [ServiceType.Regular], 1));
        Assert.Throws<ArgumentException>(() => new WindowDefinition("01", [], 1));
        Assert.Throws<ArgumentOutOfRangeException>(() => new WindowDefinition("01", [ServiceType.Regular], -1));
    }
}
