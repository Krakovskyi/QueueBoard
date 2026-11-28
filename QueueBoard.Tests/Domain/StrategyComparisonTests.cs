using QueueBoard.Api.Domain;
using QueueBoard.Tests.TestSupport;

namespace QueueBoard.Tests.Domain;

/// <summary>T08 on the pure comparison function.</summary>
public class StrategyComparisonTests
{
    private static void AssertTotals(ReferenceData.Totals expected, GroupTotals actual) =>
        Assert.Equal(
            (expected.Sum, expected.Count, expected.MeanSeconds, expected.Max),
            (actual.SumMinutes, actual.Count, actual.MeanSeconds, actual.MaxMinutes));

    private static void AssertStrategyTotals(
        (ReferenceData.Totals All, ReferenceData.Totals Regular, ReferenceData.Totals Currency) expected,
        StrategyTotals actual)
    {
        AssertTotals(expected.All, actual.All);
        AssertTotals(expected.Regular, actual.Regular);
        AssertTotals(expected.Currency, actual.Currency);
    }

    [Fact]
    [Trait("Spec", "T08")]
    public void T08_first_order_reproduces_all_24_assignments_and_aggregates()
    {
        var result = StrategyComparison.Compare(WindowConfiguration.Default, StrategyComparison.ReferenceOrder);

        Assert.Equal(ReferenceData.FirstOrder.Select(r => r.ServiceType), result.Order);
        Assert.Equal(["A", "B"], result.Strategies.Select(s => s.Id));
        var a = result.Strategies[0];
        var b = result.Strategies[1];

        Assert.Equal(
            ReferenceData.FirstOrder.Select(r => new ClientAssignment(r.Client, r.ServiceType, r.WindowA, r.WaitA)),
            a.Assignments);
        Assert.Equal(
            ReferenceData.FirstOrder.Select(r => new ClientAssignment(r.Client, r.ServiceType, r.WindowB, r.WaitB)),
            b.Assignments);

        AssertStrategyTotals(ReferenceData.FirstOrderA, a.Totals);
        AssertStrategyTotals(ReferenceData.FirstOrderB, b.Totals);
    }

    [Fact]
    [Trait("Spec", "T08")]
    public void T08_second_order_through_the_same_function_gives_the_second_aggregates()
    {
        var order = StrategyComparison.ParseOrder("RRRRRRRRFFFF");

        var result = StrategyComparison.Compare(WindowConfiguration.Default, order);

        Assert.Equal(order.ToArray(), result.Order.ToArray());
        Assert.Equal(["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "F1", "F2", "F3", "F4"],
            result.Strategies[1].Assignments.Select(x => x.Client));
        AssertStrategyTotals(ReferenceData.SecondOrderA, result.Strategies[0].Totals);
        AssertStrategyTotals(ReferenceData.SecondOrderB, result.Strategies[1].Totals);
    }

    [Fact]
    [Trait("Spec", "T08")]
    public void T08_assignments_respect_each_policy_and_reported_waits_are_backlog_before_append()
    {
        var result = StrategyComparison.Compare(WindowConfiguration.Default, StrategyComparison.ReferenceOrder);
        var windows = WindowConfiguration.Default.Windows.ToDictionary(w => w.Id);

        foreach (var (strategy, policy) in result.Strategies.Zip([AllocationPolicy.StrategyA, AllocationPolicy.StrategyB]))
        {
            var loads = windows.ToDictionary(w => w.Key, w => w.Value.InitialRemainingMinutes);
            foreach (var assignment in strategy.Assignments)
            {
                Assert.True(policy.IsEligible(windows[assignment.WindowId], assignment.ServiceType));
                Assert.Equal(loads[assignment.WindowId], assignment.WaitMinutes);
                loads[assignment.WindowId] += ServiceDurations.MinutesFor(assignment.ServiceType);
            }
        }
    }

    [Fact]
    [Trait("Spec", "T08")]
    public void T08_comparison_is_deterministic_and_depends_on_its_inputs()
    {
        var first = DomainJson.Serialize(StrategyComparison.Compare(WindowConfiguration.Default, StrategyComparison.ReferenceOrder));
        var again = DomainJson.Serialize(StrategyComparison.Compare(WindowConfiguration.Default, StrategyComparison.ReferenceOrder));
        Assert.Equal(first, again);

        // Different initial remaining minutes give different numbers: nothing is a stored table.
        var shifted = new WindowConfiguration(WindowConfiguration.Default.Windows
            .Select(w => new WindowDefinition(w.Id, w.ServiceTypes, w.InitialRemainingMinutes + 1)));
        var shiftedResult = StrategyComparison.Compare(shifted, StrategyComparison.ReferenceOrder);
        Assert.Equal(86 + 12, shiftedResult.Strategies[1].Totals.All.SumMinutes);
        Assert.Equal(88 + 12, shiftedResult.Strategies[0].Totals.All.SumMinutes);
    }

    [Fact]
    [Trait("Spec", "T08")]
    public void T08_comparison_does_not_touch_a_live_queue()
    {
        var service = new QueueService(WindowConfiguration.Default);
        Assert.IsType<TicketIssued>(service.Issue(ServiceType.Currency));
        var before = DomainJson.Serialize(service.GetSnapshot());

        StrategyComparison.Compare(WindowConfiguration.Default, StrategyComparison.ReferenceOrder);

        Assert.Equal(before, DomainJson.Serialize(service.GetSnapshot()));
    }

    [Theory]
    [InlineData(new int[0], 0, 0, null, null)]
    [InlineData(new[] { 0, 1, 0, 0, 0, 0, 0, 2 }, 3, 8, 23, 2)] // 22.5 s rounds away from zero to 23
    [InlineData(new[] { 1, 0, 0, 0, 0, 0, 0, 0 }, 1, 8, 8, 1)] // 7.5 s -> 8
    [InlineData(new[] { 1, 1, 0 }, 2, 3, 40, 1)]
    [InlineData(new[] { 1, 0, 0 }, 1, 3, 20, 1)]
    public void Group_totals_round_mean_seconds_midpoint_away_from_zero(int[] waits, int sum, int count, int? mean, int? max)
    {
        Assert.Equal(new GroupTotals(sum, count, mean, max), GroupTotals.From(waits));
    }

    [Fact]
    public void Group_with_no_clients_of_a_type_has_null_mean_and_max()
    {
        var result = StrategyComparison.Compare(WindowConfiguration.Default, StrategyComparison.ParseOrder("RRR"));

        Assert.All(result.Strategies, s => Assert.Equal(new GroupTotals(0, 0, null, null), s.Totals.Currency));
    }

    [Fact]
    public void Comparison_without_an_eligible_window_fails_loudly()
    {
        Assert.Throws<InvalidOperationException>(() =>
            StrategyComparison.Compare(TestConfigurations.NoCurrencyWindow, StrategyComparison.ParseOrder("F")));
    }
}
