using System.Collections.Immutable;

namespace QueueBoard.Api.Domain;

public enum TicketStatus
{
    Waiting,
}

/// <summary>An issued ticket. Immutable; the assignment never changes after issue.</summary>
public sealed record Ticket(
    string Number,
    ServiceType ServiceType,
    string WindowId,
    int EstimatedWaitMinutes,
    string EstimatedStartAt,
    TicketStatus Status);

/// <summary>
/// Window state in a snapshot. <see cref="CurrentOperationRemainingMinutes"/> is the operation already in progress;
/// <see cref="NextAvailableWaitMinutes"/> is the full load a new client would wait for.
/// </summary>
public sealed record WindowState(
    string Id,
    ImmutableArray<ServiceType> ServiceTypes,
    int CurrentOperationRemainingMinutes,
    int NextAvailableWaitMinutes,
    int WaitingTicketCount);

/// <summary>An immutable, internally consistent copy of the live queue.</summary>
public sealed record QueueSnapshot(
    string Now,
    ImmutableArray<WindowState> Windows,
    ImmutableArray<Ticket> Tickets);

public enum IssueError
{
    DemoLimitReached,
    NoEligibleWindow,
}

public abstract record IssueOutcome;

/// <summary>The ticket was issued; <see cref="Queue"/> is the snapshot taken in the same critical section.</summary>
public sealed record TicketIssued(Ticket Ticket, QueueSnapshot Queue) : IssueOutcome;

/// <summary>The request was refused; the queue and the number counter were not changed.</summary>
public sealed record TicketRejected(IssueError Error) : IssueOutcome;
