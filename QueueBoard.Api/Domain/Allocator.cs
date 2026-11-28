using System.Collections.Immutable;

namespace QueueBoard.Api.Domain;

/// <summary>The common allocator shared by the live board and both comparison strategies.</summary>
public static class Allocator
{
    /// <summary>
    /// Among windows eligible under <paramref name="policy"/>, returns the index of the one with the minimum
    /// current load; a tie goes to the lower numeric id. Returns -1 when no window is eligible.
    /// </summary>
    public static int SelectWindow(
        IReadOnlyList<WindowDefinition> windows,
        IReadOnlyList<int> loads,
        ServiceType serviceType,
        AllocationPolicy policy)
    {
        ArgumentNullException.ThrowIfNull(windows);
        ArgumentNullException.ThrowIfNull(loads);
        ArgumentNullException.ThrowIfNull(policy);
        if (windows.Count != loads.Count)
        {
            throw new ArgumentException("Every window needs exactly one load value.", nameof(loads));
        }

        var best = -1;
        for (var i = 0; i < windows.Count; i++)
        {
            if (!policy.IsEligible(windows[i], serviceType))
            {
                continue;
            }

            if (best < 0
                || loads[i] < loads[best]
                || (loads[i] == loads[best] && windows[i].NumericId < windows[best].NumericId))
            {
                best = i;
            }
        }

        return best;
    }
}

/// <summary>Result of one allocation: the chosen window and the wait recorded before the load was increased.</summary>
public readonly record struct Allocation(WindowDefinition Window, int WaitMinutes);

/// <summary>
/// Mutable working copy of window loads, always created fresh from a <see cref="WindowConfiguration"/>.
/// Not thread-safe by itself: the live queue guards it with its lock, each comparison run owns its own copy.
/// </summary>
public sealed class AllocationState
{
    private readonly ImmutableArray<WindowDefinition> _windows;
    private readonly int[] _loads;
    private readonly int[] _waitingCounts;

    public AllocationState(WindowConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        _windows = configuration.Windows;
        _loads = _windows.Select(window => window.InitialRemainingMinutes).ToArray();
        _waitingCounts = new int[_windows.Length];
    }

    /// <summary>
    /// Picks a window through the common allocator. On success: wait = load before append, then
    /// load += duration and waiting count += 1. On failure nothing changes.
    /// </summary>
    public bool TryAllocate(ServiceType serviceType, AllocationPolicy policy, out Allocation allocation)
    {
        var duration = ServiceDurations.MinutesFor(serviceType);
        var index = Allocator.SelectWindow(_windows, _loads, serviceType, policy);
        if (index < 0)
        {
            allocation = default;
            return false;
        }

        var wait = _loads[index];
        _loads[index] = checked(wait + duration);
        _waitingCounts[index]++;
        allocation = new Allocation(_windows[index], wait);
        return true;
    }

    /// <summary>Immutable copy of the current window state.</summary>
    public ImmutableArray<WindowState> ToWindowStates()
    {
        var builder = ImmutableArray.CreateBuilder<WindowState>(_windows.Length);
        for (var i = 0; i < _windows.Length; i++)
        {
            var window = _windows[i];
            builder.Add(new WindowState(
                window.Id,
                window.ServiceTypes,
                window.InitialRemainingMinutes,
                _loads[i],
                _waitingCounts[i]));
        }

        return builder.MoveToImmutable();
    }
}
