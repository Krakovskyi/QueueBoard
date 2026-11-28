using QueueBoard.Api.Domain;
using QueueBoard.Tests.TestSupport;

namespace QueueBoard.Tests.Domain;

/// <summary>Live board (strategy B) through the real <see cref="QueueService"/> and allocator.</summary>
public class LiveAllocationTests
{
    private static QueueService NewService() => new(WindowConfiguration.Default);

    private static TicketIssued IssueOk(QueueService service, ServiceType type) =>
        Assert.IsType<TicketIssued>(service.Issue(type));

    [Fact]
    public void Initial_snapshot_has_five_demo_windows_and_no_tickets()
    {
        var snapshot = NewService().GetSnapshot();

        Assert.Equal("09:00", snapshot.Now);
        Assert.Empty(snapshot.Tickets);
        Assert.Equal(["01", "02", "03", "04", "05"], snapshot.Windows.Select(w => w.Id));
        Assert.Equal(ReferenceData.InitialLoads, snapshot.Windows.Select(w => w.CurrentOperationRemainingMinutes));
        Assert.Equal(ReferenceData.InitialLoads, SnapshotAssert.Loads(snapshot));
        Assert.All(snapshot.Windows, w => Assert.Equal(0, w.WaitingTicketCount));
        Assert.Equal([ServiceType.Regular, ServiceType.Currency], snapshot.Windows[0].ServiceTypes.ToArray());
        Assert.Equal([ServiceType.Regular], snapshot.Windows[1].ServiceTypes.ToArray());
        Assert.Equal([ServiceType.Regular], snapshot.Windows[2].ServiceTypes.ToArray());
        Assert.Equal([ServiceType.Regular, ServiceType.Currency], snapshot.Windows[3].ServiceTypes.ToArray());
        Assert.Equal([ServiceType.Regular], snapshot.Windows[4].ServiceTypes.ToArray());
    }

    [Fact]
    [Trait("Spec", "T02")]
    public void T02_first_currency_ticket_is_B001_on_window_01_wait_2_start_0902()
    {
        var service = NewService();
        var before = service.GetSnapshot();

        var issued = IssueOk(service, ServiceType.Currency);

        Assert.Equal(new Ticket("B-001", ServiceType.Currency, "01", 2, "09:02", TicketStatus.Waiting), issued.Ticket);
        var window01 = issued.Queue.Windows[0];
        Assert.Equal(7, window01.NextAvailableWaitMinutes);
        Assert.Equal(1, window01.WaitingTicketCount);
        Assert.Equal(2, window01.CurrentOperationRemainingMinutes);
        for (var i = 1; i < 5; i++)
        {
            var was = before.Windows[i];
            var now = issued.Queue.Windows[i];
            Assert.Equal(
                (was.Id, was.CurrentOperationRemainingMinutes, was.NextAvailableWaitMinutes, was.WaitingTicketCount),
                (now.Id, now.CurrentOperationRemainingMinutes, now.NextAvailableWaitMinutes, now.WaitingTicketCount));
            Assert.Equal(was.ServiceTypes.ToArray(), now.ServiceTypes.ToArray());
        }

        Assert.Equal([issued.Ticket], issued.Queue.Tickets.ToArray());
        Assert.Equal(DomainJson.Serialize(issued.Queue), DomainJson.Serialize(service.GetSnapshot()));
    }

    [Fact]
    [Trait("Spec", "T03")]
    public void T03_two_currency_tickets_go_to_01_then_04()
    {
        var service = NewService();

        var first = IssueOk(service, ServiceType.Currency);
        var second = IssueOk(service, ServiceType.Currency);

        Assert.Equal(new Ticket("B-001", ServiceType.Currency, "01", 2, "09:02", TicketStatus.Waiting), first.Ticket);
        Assert.Equal(new Ticket("B-002", ServiceType.Currency, "04", 6, "09:06", TicketStatus.Waiting), second.Ticket);
        Assert.Equal([7, 4, 5, 11, 7], SnapshotAssert.Loads(second.Queue));
        Assert.Equal([1, 0, 0, 1, 0], second.Queue.Windows.Select(w => w.WaitingTicketCount));
        Assert.Equal([first.Ticket, second.Ticket], second.Queue.Tickets.ToArray());
    }

    [Fact]
    [Trait("Spec", "T03")]
    public void T03_four_currency_tickets_accumulate_backlog()
    {
        var service = NewService();

        var tickets = Enumerable.Range(0, 4).Select(_ => IssueOk(service, ServiceType.Currency)).ToList();

        Assert.Equal(
            [("B-001", "01", 2), ("B-002", "04", 6), ("B-003", "01", 7), ("B-004", "04", 11)],
            tickets.Select(t => (t.Ticket.Number, t.Ticket.WindowId, t.Ticket.EstimatedWaitMinutes)));
        Assert.Equal(["09:02", "09:06", "09:07", "09:11"], tickets.Select(t => t.Ticket.EstimatedStartAt));
        var final = service.GetSnapshot();
        Assert.Equal(12, final.Windows[0].NextAvailableWaitMinutes);
        Assert.Equal(16, final.Windows[3].NextAvailableWaitMinutes);
        Assert.Equal([12, 4, 5, 16, 7], SnapshotAssert.Loads(final));
        Assert.Equal([2, 0, 0, 2, 0], final.Windows.Select(w => w.WaitingTicketCount));
    }

    [Fact]
    [Trait("Spec", "T03b")]
    public void T03b_twelve_requests_through_live_allocator_match_strategy_B_reference_assignments()
    {
        var service = NewService();

        var issued = ReferenceData.FirstOrder.Select(row => IssueOk(service, row.ServiceType)).ToList();

        for (var i = 0; i < issued.Count; i++)
        {
            var row = ReferenceData.FirstOrder[i];
            var ticket = issued[i].Ticket;
            Assert.Equal(QueueService.FormatNumber(i + 1), ticket.Number);
            Assert.Equal(row.ServiceType, ticket.ServiceType);
            Assert.True((row.WindowB, row.WaitB) == (ticket.WindowId, ticket.EstimatedWaitMinutes),
                $"{row.Client}: expected {row.WindowB}/{row.WaitB}, got {ticket.WindowId}/{ticket.EstimatedWaitMinutes}");
        }

        var final = service.GetSnapshot();
        Assert.Equal(12, final.Tickets.Select(t => t.Number).Distinct().Count());
        Assert.Equal(issued.Select(i => i.Ticket), final.Tickets);
        Assert.Equal([18, 13, 11, 16, 10], SnapshotAssert.Loads(final));
        Assert.Equal(24 + (8 * 3) + (4 * 5), SnapshotAssert.Loads(final).Sum());
        SnapshotAssert.Consistent(final, WindowConfiguration.Default);
    }

    [Fact]
    [Trait("Spec", "T04")]
    public void T04_first_regular_ticket_is_B001_on_window_01_wait_2()
    {
        var service = NewService();

        var issued = IssueOk(service, ServiceType.Regular);

        Assert.Equal(new Ticket("B-001", ServiceType.Regular, "01", 2, "09:02", TicketStatus.Waiting), issued.Ticket);
        Assert.Equal(5, issued.Queue.Windows[0].NextAvailableWaitMinutes);
        Assert.Equal(1, issued.Queue.Windows[0].WaitingTicketCount);
        Assert.Equal([5, 4, 5, 6, 7], SnapshotAssert.Loads(issued.Queue));
    }

    [Fact]
    [Trait("Spec", "T04")]
    public void T04_regular_is_eligible_on_all_five_windows_under_strategy_B()
    {
        var windows = WindowConfiguration.Default.Windows;
        Assert.All(windows, w => Assert.True(AllocationPolicy.StrategyB.IsEligible(w, ServiceType.Regular)));

        // Each window, when it is the unique least loaded one, really receives the regular client.
        for (var target = 0; target < windows.Length; target++)
        {
            var loads = Enumerable.Repeat(10, windows.Length).ToArray();
            loads[target] = 1;
            Assert.Equal(target, Allocator.SelectWindow(windows, loads, ServiceType.Regular, AllocationPolicy.StrategyB));
        }
    }

    [Fact]
    [Trait("Spec", "T04")]
    public void T04_three_regular_in_a_row_break_ties_by_lower_id()
    {
        var service = NewService();

        var tickets = Enumerable.Range(0, 3).Select(_ => IssueOk(service, ServiceType.Regular).Ticket).ToList();

        Assert.Equal(
            [("B-001", "01", 2), ("B-002", "02", 4), ("B-003", "01", 5)],
            tickets.Select(t => (t.Number, t.WindowId, t.EstimatedWaitMinutes)));
    }

    [Fact]
    public void Currency_is_eligible_only_on_currency_windows_under_strategy_B()
    {
        var eligible = WindowConfiguration.Default.Windows
            .Where(w => AllocationPolicy.StrategyB.IsEligible(w, ServiceType.Currency))
            .Select(w => w.Id);
        Assert.Equal(["01", "04"], eligible);
    }

    [Fact]
    public void Strategy_A_keeps_currency_windows_for_currency_clients()
    {
        var windows = WindowConfiguration.Default.Windows;
        Assert.Equal(["02", "03", "05"],
            windows.Where(w => AllocationPolicy.StrategyA.IsEligible(w, ServiceType.Regular)).Select(w => w.Id));
        Assert.Equal(["01", "04"],
            windows.Where(w => AllocationPolicy.StrategyA.IsEligible(w, ServiceType.Currency)).Select(w => w.Id));
    }

    [Fact]
    public void Allocator_breaks_ties_by_numeric_id_even_if_input_is_not_sorted()
    {
        WindowDefinition[] windows =
        [
            new("10", [ServiceType.Regular], 0),
            new("02", [ServiceType.Regular], 0),
            new("07", [ServiceType.Regular], 0),
        ];

        var chosen = Allocator.SelectWindow(windows, [3, 3, 3], ServiceType.Regular, AllocationPolicy.StrategyB);

        Assert.Equal("02", windows[chosen].Id);
    }

    [Fact]
    public void Allocator_returns_minus_one_when_nothing_is_eligible()
    {
        var windows = TestConfigurations.NoCurrencyWindow.Windows;
        Assert.Equal(-1, Allocator.SelectWindow(windows, [0, 0], ServiceType.Currency, AllocationPolicy.StrategyB));
    }

    [Fact]
    public void Snapshots_are_immutable_copies_not_live_views()
    {
        var service = NewService();
        var early = service.GetSnapshot();
        var earlyJson = DomainJson.Serialize(early);

        IssueOk(service, ServiceType.Currency);
        IssueOk(service, ServiceType.Regular);

        Assert.Equal(earlyJson, DomainJson.Serialize(early));
        Assert.Empty(early.Tickets);
    }

    [Theory]
    [InlineData(0, "09:00")]
    [InlineData(2, "09:02")]
    [InlineData(61, "10:01")]
    [InlineData(501, "17:21")]
    public void Simulation_clock_formats_start_plus_wait(int wait, string expected)
    {
        Assert.Equal(expected, SimulationClock.FormatAfter(wait));
    }
}
