using System.Collections.Immutable;
using System.Globalization;

namespace QueueBoard.Api.Domain;

public sealed record ClientAssignment(string Client, ServiceType ServiceType, string WindowId, int WaitMinutes);

/// <summary>
/// Aggregate of waits for one group. <see cref="MeanSeconds"/> = round(60 * sum / count), midpoint away from zero;
/// an empty group has a null mean and max.
/// </summary>
public sealed record GroupTotals(int SumMinutes, int Count, int? MeanSeconds, int? MaxMinutes)
{
    public static GroupTotals From(IReadOnlyCollection<int> waits)
    {
        ArgumentNullException.ThrowIfNull(waits);
        if (waits.Count == 0)
        {
            return new GroupTotals(0, 0, null, null);
        }

        var sum = waits.Sum();
        var meanSeconds = (int)Math.Round(60m * sum / waits.Count, MidpointRounding.AwayFromZero);
        return new GroupTotals(sum, waits.Count, meanSeconds, waits.Max());
    }
}

public sealed record StrategyTotals(GroupTotals All, GroupTotals Regular, GroupTotals Currency);

public sealed record StrategyResult(string Id, ImmutableArray<ClientAssignment> Assignments, StrategyTotals Totals);

public sealed record ComparisonResult(ImmutableArray<ServiceType> Order, ImmutableArray<StrategyResult> Strategies);

/// <summary>
/// Strategy comparison: all clients arrive at 09:00 in a given order; each strategy runs on its own fresh copy of the
/// initial window state through the same <see cref="Allocator"/>, differing only in its <see cref="AllocationPolicy"/>.
/// Pure: no shared state is read or written.
/// </summary>
public static class StrategyComparison
{
    /// <summary>The order used by GET /api/comparison: RRRRFRRFRRFF (8 regular, 4 currency).</summary>
    public static ImmutableArray<ServiceType> ReferenceOrder { get; } = ParseOrder("RRRRFRRFRRFF");

    /// <summary>Parses a compact order such as "RRFF": R = Regular, F = Currency.</summary>
    public static ImmutableArray<ServiceType> ParseOrder(string letters)
    {
        ArgumentNullException.ThrowIfNull(letters);
        return letters.Select(letter => letter switch
        {
            'R' => ServiceType.Regular,
            'F' => ServiceType.Currency,
            _ => throw new ArgumentException($"Unexpected order letter '{letter}'; use R or F.", nameof(letters)),
        }).ToImmutableArray();
    }

    /// <param name="initialState">Windows with their compatibility and initial remaining minutes.</param>
    /// <param name="order">Arrival order of the clients.</param>
    public static ComparisonResult Compare(WindowConfiguration initialState, IReadOnlyList<ServiceType> order)
    {
        ArgumentNullException.ThrowIfNull(initialState);
        ArgumentNullException.ThrowIfNull(order);

        var orderCopy = order.ToImmutableArray();
        return new ComparisonResult(
            orderCopy,
            [
                Run(initialState, orderCopy, AllocationPolicy.StrategyA),
                Run(initialState, orderCopy, AllocationPolicy.StrategyB),
            ]);
    }

    private static StrategyResult Run(WindowConfiguration initialState, ImmutableArray<ServiceType> order, AllocationPolicy policy)
    {
        var state = new AllocationState(initialState);
        var assignments = ImmutableArray.CreateBuilder<ClientAssignment>(order.Length);
        var regularCount = 0;
        var currencyCount = 0;

        foreach (var serviceType in order)
        {
            var client = serviceType == ServiceType.Regular
                ? string.Create(CultureInfo.InvariantCulture, $"R{++regularCount}")
                : string.Create(CultureInfo.InvariantCulture, $"F{++currencyCount}");

            if (!state.TryAllocate(serviceType, policy, out var allocation))
            {
                throw new InvalidOperationException(
                    $"Strategy {policy.Id} has no eligible window for {serviceType} client {client}.");
            }

            assignments.Add(new ClientAssignment(client, serviceType, allocation.Window.Id, allocation.WaitMinutes));
        }

        var all = assignments.MoveToImmutable();
        var totals = new StrategyTotals(
            GroupTotals.From(all.Select(a => a.WaitMinutes).ToArray()),
            GroupTotals.From(all.Where(a => a.ServiceType == ServiceType.Regular).Select(a => a.WaitMinutes).ToArray()),
            GroupTotals.From(all.Where(a => a.ServiceType == ServiceType.Currency).Select(a => a.WaitMinutes).ToArray()));

        return new StrategyResult(policy.Id, all, totals);
    }
}
