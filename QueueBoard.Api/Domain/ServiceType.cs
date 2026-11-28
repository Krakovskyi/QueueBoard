namespace QueueBoard.Api.Domain;

/// <summary>The service a client asks for. Serialized by name: "Regular" or "Currency".</summary>
public enum ServiceType
{
    Regular,
    Currency,
}

/// <summary>Fixed duration estimates for a new operation (minutes).</summary>
public static class ServiceDurations
{
    public const int RegularMinutes = 3;
    public const int CurrencyMinutes = 5;

    public static int MinutesFor(ServiceType serviceType) => serviceType switch
    {
        ServiceType.Regular => RegularMinutes,
        ServiceType.Currency => CurrencyMinutes,
        _ => throw new ArgumentOutOfRangeException(nameof(serviceType), serviceType, "Unknown service type."),
    };
}
