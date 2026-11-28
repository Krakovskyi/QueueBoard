using System.Collections.Immutable;
using System.Globalization;
using System.Security.Cryptography;

namespace QueueBoard.Api.Domain;

/// <summary>
/// The single in-memory source of truth for the live board (strategy B).
/// Every read and every mutation runs under one lock, so selection, numbering, append, load update and the
/// returned snapshot form one atomic step. Snapshots are immutable copies, never references to live state.
/// </summary>
public sealed class QueueService
{
    /// <summary>Maximum number of tickets in one demo session (B-001 … B-200).</summary>
    public const int Capacity = 200;

    private readonly Lock _gate = new();
    private readonly WindowConfiguration _configuration;
    private readonly List<Ticket> _tickets = new(Capacity);
    private AllocationState _state;
    private string _demoSessionId;

    public QueueService(WindowConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        _configuration = configuration;
        _state = new AllocationState(configuration);
        _demoSessionId = NewDemoSessionId(previous: null);
    }

    public static string FormatNumber(int sequence) =>
        string.Create(CultureInfo.InvariantCulture, $"B-{sequence:000}");

    public QueueSnapshot GetSnapshot()
    {
        lock (_gate)
        {
            return CreateSnapshot();
        }
    }

    public IssueOutcome Issue(ServiceType serviceType)
    {
        if (!Enum.IsDefined(serviceType))
        {
            throw new ArgumentOutOfRangeException(nameof(serviceType), serviceType, "Unknown service type.");
        }

        lock (_gate)
        {
            if (_tickets.Count >= Capacity)
            {
                return new TicketRejected(IssueError.DemoLimitReached);
            }

            if (!_state.TryAllocate(serviceType, AllocationPolicy.StrategyB, out var allocation))
            {
                return new TicketRejected(IssueError.NoEligibleWindow);
            }

            var ticket = new Ticket(
                FormatNumber(_tickets.Count + 1),
                serviceType,
                allocation.Window.Id,
                allocation.WaitMinutes,
                SimulationClock.FormatAfter(allocation.WaitMinutes),
                TicketStatus.Waiting);
            _tickets.Add(ticket);
            return new TicketIssued(ticket, CreateSnapshot());
        }
    }

    /// <summary>
    /// Restores the initial loads, empties the ticket list, restarts numbering at B-001 and starts a new demo session
    /// (a new <see cref="QueueSnapshot.DemoSessionId"/>).
    /// </summary>
    public QueueSnapshot Reset()
    {
        lock (_gate)
        {
            _tickets.Clear();
            _state = new AllocationState(_configuration);
            _demoSessionId = NewDemoSessionId(_demoSessionId);
            return CreateSnapshot();
        }
    }

    private QueueSnapshot CreateSnapshot() =>
        new(SimulationClock.Start, _demoSessionId, _state.ToWindowStates(), _tickets.ToImmutableArray());

    /// <summary>8 random bytes as lowercase hex; guaranteed to differ from the previous session id.</summary>
    private static string NewDemoSessionId(string? previous)
    {
        string next;
        do
        {
            next = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8));
        }
        while (next == previous);

        return next;
    }
}
