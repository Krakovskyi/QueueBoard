namespace QueueBoard.Api.Domain;

/// <summary>
/// Eligibility filter applied before the common allocator. Window compatibility never changes;
/// a policy only narrows which compatible windows a strategy may use.
/// </summary>
public sealed class AllocationPolicy
{
    private readonly Func<WindowDefinition, ServiceType, bool> _isEligible;

    private AllocationPolicy(string id, Func<WindowDefinition, ServiceType, bool> isEligible)
    {
        Id = id;
        _isEligible = isEligible;
    }

    /// <summary>Strategy B (live board): any window that supports the service.</summary>
    public static AllocationPolicy StrategyB { get; } = new("B", static (window, serviceType) => window.Supports(serviceType));

    /// <summary>
    /// Strategy A (comparison only): currency clients go to currency windows; regular clients only to windows
    /// that do not support currency, so currency windows stay reserved.
    /// </summary>
    public static AllocationPolicy StrategyA { get; } = new("A", static (window, serviceType) => serviceType == ServiceType.Currency
        ? window.Supports(ServiceType.Currency)
        : window.Supports(serviceType) && !window.Supports(ServiceType.Currency));

    public string Id { get; }

    public bool IsEligible(WindowDefinition window, ServiceType serviceType)
    {
        ArgumentNullException.ThrowIfNull(window);
        return _isEligible(window, serviceType);
    }
}
