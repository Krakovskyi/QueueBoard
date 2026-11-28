using QueueBoard.Api.Domain;

namespace QueueBoard.Tests.TestSupport;

/// <summary>
/// Expected strategy comparison results: per-client assignments and totals for the order RRRRFRRFRRFF, and totals for
/// the second order RRRRRRRRFFFF (both with initial remaining minutes 2/4/5/6/7 on windows 01-05).
/// </summary>
public static class ReferenceData
{
    public sealed record Row(string Client, ServiceType ServiceType, string WindowA, int WaitA, string WindowB, int WaitB);

    public sealed record Totals(int Sum, int Count, int? MeanSeconds, int? Max);

    public static IReadOnlyList<Row> FirstOrder { get; } =
    [
        new("R1", ServiceType.Regular, "02", 4, "01", 2),
        new("R2", ServiceType.Regular, "03", 5, "02", 4),
        new("R3", ServiceType.Regular, "02", 7, "01", 5),
        new("R4", ServiceType.Regular, "05", 7, "03", 5),
        new("F1", ServiceType.Currency, "01", 2, "04", 6),
        new("R5", ServiceType.Regular, "03", 8, "02", 7),
        new("R6", ServiceType.Regular, "02", 10, "05", 7),
        new("F2", ServiceType.Currency, "04", 6, "01", 8),
        new("R7", ServiceType.Regular, "05", 10, "03", 8),
        new("R8", ServiceType.Regular, "03", 11, "02", 10),
        new("F3", ServiceType.Currency, "01", 7, "04", 11),
        new("F4", ServiceType.Currency, "04", 11, "01", 13),
    ];

    // (all, regular, currency) per strategy, first order.
    public static (Totals All, Totals Regular, Totals Currency) FirstOrderA { get; } =
        (new(88, 12, 440, 11), new(62, 8, 465, 11), new(26, 4, 390, 11));

    public static (Totals All, Totals Regular, Totals Currency) FirstOrderB { get; } =
        (new(86, 12, 430, 13), new(48, 8, 360, 10), new(38, 4, 570, 13));

    // Second order RRRRRRRRFFFF.
    public static (Totals All, Totals Regular, Totals Currency) SecondOrderA { get; } =
        (new(88, 12, 440, 11), new(62, 8, 465, 11), new(26, 4, 390, 11));

    public static (Totals All, Totals Regular, Totals Currency) SecondOrderB { get; } =
        (new(94, 12, 470, 16), new(44, 8, 330, 8), new(50, 4, 750, 16));

    public static int[] InitialLoads { get; } = [2, 4, 5, 6, 7];
}
