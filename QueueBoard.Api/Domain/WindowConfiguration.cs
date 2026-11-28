using System.Collections.Immutable;

namespace QueueBoard.Api.Domain;

/// <summary>A service window: its id ("01"), the services it supports and the remaining minutes of its current operation.</summary>
public sealed class WindowDefinition
{
    public WindowDefinition(string id, IEnumerable<ServiceType> serviceTypes, int initialRemainingMinutes)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(id);
        if (!id.All(char.IsAsciiDigit))
        {
            throw new ArgumentException("Window id must consist of digits, e.g. \"01\".", nameof(id));
        }

        ArgumentNullException.ThrowIfNull(serviceTypes);
        ArgumentOutOfRangeException.ThrowIfNegative(initialRemainingMinutes);

        var types = serviceTypes.Distinct().Order().ToImmutableArray();
        if (types.IsEmpty)
        {
            throw new ArgumentException("A window must support at least one service type.", nameof(serviceTypes));
        }

        if (types.Any(type => !Enum.IsDefined(type)))
        {
            throw new ArgumentOutOfRangeException(nameof(serviceTypes), "Unknown service type.");
        }

        Id = id;
        NumericId = int.Parse(id, System.Globalization.CultureInfo.InvariantCulture);
        ServiceTypes = types;
        InitialRemainingMinutes = initialRemainingMinutes;
    }

    public string Id { get; }

    /// <summary>Numeric value of <see cref="Id"/>; ties between equally loaded windows go to the lower number.</summary>
    public int NumericId { get; }

    public ImmutableArray<ServiceType> ServiceTypes { get; }

    public int InitialRemainingMinutes { get; }

    public bool Supports(ServiceType serviceType) => ServiceTypes.Contains(serviceType);
}

/// <summary>
/// The set of windows and their initial state. Injected as a singleton; <see cref="Default"/> is the five windows of the brief.
/// </summary>
public sealed class WindowConfiguration
{
    public WindowConfiguration(IEnumerable<WindowDefinition> windows)
    {
        ArgumentNullException.ThrowIfNull(windows);
        var ordered = windows.OrderBy(window => window.NumericId).ToImmutableArray();
        if (ordered.IsEmpty)
        {
            throw new ArgumentException("At least one window is required.", nameof(windows));
        }

        if (ordered.Select(window => window.NumericId).Distinct().Count() != ordered.Length)
        {
            throw new ArgumentException("Window ids must be unique.", nameof(windows));
        }

        Windows = ordered;
    }

    /// <summary>01 R+F rem 2; 02 R rem 4; 03 R rem 5; 04 R+F rem 6; 05 R rem 7.</summary>
    public static WindowConfiguration Default { get; } = new(
    [
        new WindowDefinition("01", [ServiceType.Regular, ServiceType.Currency], 2),
        new WindowDefinition("02", [ServiceType.Regular], 4),
        new WindowDefinition("03", [ServiceType.Regular], 5),
        new WindowDefinition("04", [ServiceType.Regular, ServiceType.Currency], 6),
        new WindowDefinition("05", [ServiceType.Regular], 7),
    ]);

    /// <summary>Windows ordered by numeric id.</summary>
    public ImmutableArray<WindowDefinition> Windows { get; }
}
