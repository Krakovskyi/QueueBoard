using System.Globalization;

namespace QueueBoard.Api.Domain;

/// <summary>
/// The demo clock is fixed at 09:00 (no real timer). Times are "start + whole minutes", formatted HH:mm.
/// </summary>
public static class SimulationClock
{
    public const int StartMinuteOfDay = 9 * 60;

    public static string Start { get; } = FormatAfter(0);

    public static string FormatAfter(int minutesFromStart)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(minutesFromStart);
        var total = StartMinuteOfDay + minutesFromStart;
        return string.Create(CultureInfo.InvariantCulture, $"{total / 60:00}:{total % 60:00}");
    }
}
