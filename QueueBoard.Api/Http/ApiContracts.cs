using System.Collections.Immutable;
using System.Text.Json.Serialization;
using QueueBoard.Api.Domain;

namespace QueueBoard.Api.Http;

/// <summary>Body of every failed request: <c>{"code":"...","message":"..."}</c>.</summary>
public sealed record ApiError(string Code, string Message);

public static class ApiErrors
{
    public static ApiError PayloadTooLarge { get; } =
        new("payload_too_large", "Запит завеликий.");

    public static ApiError MalformedRequest { get; } =
        new("malformed_request", "Некоректний запит: очікується JSON-об'єкт.");

    public static ApiError InvalidServiceType { get; } =
        new("invalid_service_type", "Невідомий тип послуги. Допустимо: Regular або Currency.");

    public static ApiError DemoLimitReached { get; } =
        new("demo_limit_reached", "Демо заповнене. Скиньте демо.");

    public static ApiError NoEligibleWindow { get; } =
        new("no_eligible_window", "Немає придатного вікна для цієї послуги.");

    public static ApiError For(IssueError error) => error switch
    {
        IssueError.DemoLimitReached => DemoLimitReached,
        IssueError.NoEligibleWindow => NoEligibleWindow,
        _ => throw new ArgumentOutOfRangeException(nameof(error), error, "Unknown issue error."),
    };
}

/// <summary>201 body of POST /api/tickets.</summary>
public sealed record IssueTicketResponse(Ticket Ticket, QueueSnapshot Queue);

/// <summary>200 body of GET /healthz.</summary>
public sealed record HealthResponse(bool Ready, string Generation);

/// <summary>Durations keyed by service type name, serialized as <c>{"Regular":3,"Currency":5}</c>.</summary>
public sealed record ComparisonDurations(
    [property: JsonPropertyName("Regular")] int Regular,
    [property: JsonPropertyName("Currency")] int Currency);

/// <summary>200 body of GET /api/comparison.</summary>
public sealed record ComparisonResponse(
    string SimulationStart,
    ComparisonDurations Durations,
    ImmutableArray<ServiceType> Order,
    ImmutableArray<StrategyResult> Strategies)
{
    public static ComparisonResponse From(ComparisonResult result)
    {
        ArgumentNullException.ThrowIfNull(result);
        return new ComparisonResponse(
            SimulationClock.Start,
            new ComparisonDurations(ServiceDurations.RegularMinutes, ServiceDurations.CurrencyMinutes),
            result.Order,
            result.Strategies);
    }
}
