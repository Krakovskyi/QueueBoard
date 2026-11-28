using System.Collections.Concurrent;
using QueueBoard.Api.Domain;
using QueueBoard.Tests.TestSupport;

namespace QueueBoard.Tests.Domain;

/// <summary>T06 on the domain service: real threads released together by a <see cref="Barrier"/>.</summary>
public class ConcurrencyTests
{
    private static readonly TimeSpan StartTimeout = TimeSpan.FromSeconds(30);

    /// <summary>Starts one dedicated thread per action, releases them together and returns the results in input order.</summary>
    private static T[] RunSynchronized<T>(IReadOnlyList<Func<T>> actions)
    {
        var results = new T[actions.Count];
        var failures = new ConcurrentQueue<Exception>();
        using var barrier = new Barrier(actions.Count);
        var threads = actions.Select((action, index) => new Thread(() =>
        {
            try
            {
                if (!barrier.SignalAndWait(StartTimeout))
                {
                    throw new TimeoutException("Synchronized start timed out.");
                }

                results[index] = action();
            }
            catch (Exception ex)
            {
                failures.Enqueue(ex);
            }
        })).ToList();

        threads.ForEach(t => t.Start());
        threads.ForEach(t => t.Join());
        Assert.Empty(failures);
        return results;
    }

    [Fact]
    [Trait("Spec", "T06")]
    public void T06_fifty_parallel_mixed_requests_get_unique_sequential_numbers_and_replay_identically()
    {
        var service = new QueueService(WindowConfiguration.Default);
        var types = Enumerable.Range(0, 50).Select(i => i % 2 == 0 ? ServiceType.Regular : ServiceType.Currency).ToArray();
        Assert.Equal(25, types.Count(t => t == ServiceType.Currency));

        var outcomes = RunSynchronized(types.Select(t => (Func<IssueOutcome>)(() => service.Issue(t))).ToList());

        var tickets = outcomes.Select(o => Assert.IsType<TicketIssued>(o).Ticket).ToList();
        Assert.Equal(
            Enumerable.Range(1, 50).Select(QueueService.FormatNumber),
            tickets.Select(t => t.Number).Order(StringComparer.Ordinal));

        var final = service.GetSnapshot();
        Assert.Equal(50, final.Tickets.Length);
        Assert.Equal(tickets.OrderBy(t => t.Number, StringComparer.Ordinal), final.Tickets);
        SnapshotAssert.Consistent(final, WindowConfiguration.Default);

        // Each caller's own snapshot was taken atomically with its ticket.
        foreach (var issued in outcomes.Cast<TicketIssued>())
        {
            Assert.Equal(issued.Ticket, issued.Queue.Tickets[^1]);
            SnapshotAssert.Consistent(issued.Queue, WindowConfiguration.Default);
        }

        AssertSequentialReplayMatches(final);
    }

    [Fact]
    [Trait("Spec", "T06")]
    public void T06_fifty_parallel_currency_requests_split_25_25_between_01_and_04()
    {
        var service = new QueueService(WindowConfiguration.Default);

        var outcomes = RunSynchronized(
            Enumerable.Range(0, 50).Select(_ => (Func<IssueOutcome>)(() => service.Issue(ServiceType.Currency))).ToList());

        Assert.All(outcomes, o => Assert.IsType<TicketIssued>(o));
        var final = service.GetSnapshot();
        Assert.Equal(25, final.Tickets.Count(t => t.WindowId == "01"));
        Assert.Equal(25, final.Tickets.Count(t => t.WindowId == "04"));
        Assert.Equal([127, 4, 5, 131, 7], SnapshotAssert.Loads(final));
        Assert.Equal([25, 0, 0, 25, 0], final.Windows.Select(w => w.WaitingTicketCount));
        SnapshotAssert.Consistent(final, WindowConfiguration.Default);
    }

    [Fact]
    [Trait("Spec", "T06")]
    public void T06_concurrent_issue_reset_and_read_always_produce_consistent_snapshots()
    {
        const int issuers = 6;
        const int issuesPerIssuer = 300;
        const int readers = 3;
        const int readsPerReader = 300;
        const int resets = 40;

        var configuration = WindowConfiguration.Default;
        var service = new QueueService(configuration);
        var issuedCount = 0;
        var limitCount = 0;
        var sessionIds = new List<string> { service.GetSnapshot().DemoSessionId };
        var observedSessionIds = new ConcurrentBag<string>();

        var actions = new List<Func<int>>();
        for (var i = 0; i < issuers; i++)
        {
            var seed = i;
            actions.Add(() =>
            {
                var random = new Random(seed);
                for (var n = 0; n < issuesPerIssuer; n++)
                {
                    var type = random.Next(2) == 0 ? ServiceType.Regular : ServiceType.Currency;
                    switch (service.Issue(type))
                    {
                        case TicketIssued issued:
                            Assert.Equal(issued.Ticket, issued.Queue.Tickets[^1]);
                            SnapshotAssert.Consistent(issued.Queue, configuration);
                            observedSessionIds.Add(issued.Queue.DemoSessionId);
                            Interlocked.Increment(ref issuedCount);
                            break;
                        case TicketRejected { Error: IssueError.DemoLimitReached }:
                            Interlocked.Increment(ref limitCount);
                            break;
                        default:
                            Assert.Fail("Unexpected outcome.");
                            break;
                    }
                }

                return 0;
            });
        }

        for (var i = 0; i < readers; i++)
        {
            actions.Add(() =>
            {
                for (var n = 0; n < readsPerReader; n++)
                {
                    var snapshot = service.GetSnapshot();
                    SnapshotAssert.Consistent(snapshot, configuration);
                    observedSessionIds.Add(snapshot.DemoSessionId);
                }

                return 0;
            });
        }

        actions.Add(() =>
        {
            for (var n = 0; n < resets; n++)
            {
                var reset = service.Reset();
                Assert.Empty(reset.Tickets);
                Assert.Equal(ReferenceData.InitialLoads, SnapshotAssert.Loads(reset));
                sessionIds.Add(reset.DemoSessionId); // only this thread writes the list
                Thread.Sleep(1);
            }

            return 0;
        });

        RunSynchronized(actions);

        Assert.True(issuedCount > 0);
        Assert.Equal(issuers * issuesPerIssuer, issuedCount + limitCount);
        SnapshotAssert.Consistent(service.GetSnapshot(), configuration);

        // Every reset started a new session, and every snapshot carried the initial id or one created by a reset.
        Assert.Equal(resets + 1, sessionIds.Distinct().Count());
        Assert.All(observedSessionIds, id => Assert.Contains(id, sessionIds));
        Assert.Equal(sessionIds[^1], service.GetSnapshot().DemoSessionId);
    }

    /// <summary>
    /// Replays the same service types sequentially, ordered by assigned ticket number, on a fresh service:
    /// every window/wait and every final load must be identical, and total load = 24 + sum of durations.
    /// </summary>
    internal static void AssertSequentialReplayMatches(QueueSnapshot concurrent)
    {
        var replay = new QueueService(WindowConfiguration.Default);
        foreach (var ticket in concurrent.Tickets.OrderBy(t => t.Number, StringComparer.Ordinal))
        {
            var replayed = Assert.IsType<TicketIssued>(replay.Issue(ticket.ServiceType)).Ticket;
            Assert.Equal(ticket, replayed);
        }

        var replayFinal = replay.GetSnapshot();
        SnapshotAssert.SameQueueState(concurrent, replayFinal);
        var durations = concurrent.Tickets.Sum(t => ServiceDurations.MinutesFor(t.ServiceType));
        Assert.Equal(24 + durations, SnapshotAssert.Loads(replayFinal).Sum());
    }
}
