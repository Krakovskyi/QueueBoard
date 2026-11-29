import { useCallback, useRef, useState } from 'react'
import {
  fetchQueue,
  issueTicket,
  resetDemo,
  type IssueResult,
  type QueueLoadResult,
  type QueueSnapshot,
  type ResetResult,
  type ServiceType,
  type Ticket,
  type UnknownReason,
} from './api'

export type BusyAction = 'issue' | 'reset' | null

/** Status of the single read-only GET done after an uncertain POST. */
export type FollowUpRefresh = 'pending' | 'done' | 'failed'

export type IssueState =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'success' }
  | { kind: 'rejected'; code: string | null; message: string }
  | { kind: 'unknown'; reason: UnknownReason; refresh: FollowUpRefresh }

/** A ticket confirmed by a 201 response, with the demo session it belongs to. */
export interface PersonalTicket {
  ticket: Ticket
  /** demoSessionId of the snapshot returned together with the ticket (null if not sent). */
  demoSessionId: string | null
  /** Different for every ticket confirmed on this page, even when number and session repeat. */
  confirmation: number
}

/**
 * current: the personal ticket belongs to the demo session shown now;
 * reset: the shared demo was reset since the ticket was issued (session id changed);
 * missing: the ticket is not in the current server journal.
 */
export type PersonalStatus = 'current' | 'reset' | 'missing'

export function personalStatus(personal: PersonalTicket | null, snapshot: QueueSnapshot | null): PersonalStatus {
  if (personal === null || snapshot === null) return 'current'
  const currentSession = snapshot.demoSessionId ?? null
  if (
    personal.demoSessionId !== null &&
    currentSession !== null &&
    personal.demoSessionId !== currentSession
  ) {
    return 'reset'
  }
  const t = personal.ticket
  const inJournal = snapshot.tickets.some(
    (x) =>
      x.number === t.number &&
      x.windowId === t.windowId &&
      x.serviceType === t.serviceType &&
      x.estimatedStartAt === t.estimatedStartAt,
  )
  return inJournal ? 'current' : 'missing'
}

export interface BoardNotice {
  tone: 'info' | 'success' | 'warning' | 'error'
  text: string
  detail?: string
}

/**
 * auto: re-read unless a request is already in flight;
 * if-empty: only when nothing has been loaded yet;
 * manual: explicit user action ("Оновити" / "Спробувати ще раз").
 */
export type RefreshMode = 'auto' | 'if-empty' | 'manual'

type InternalRefreshMode = RefreshMode | 'follow-up' | 'verify'

export interface QueueBoard {
  snapshot: QueueSnapshot | null
  loading: boolean
  /** Last GET failure; when a snapshot exists it is shown as the last confirmed state. */
  loadError: string | null
  busy: BusyAction
  selectedService: ServiceType
  issueState: IssueState
  /** Last ticket confirmed by a 201 response while this page is open. */
  personal: PersonalTicket | null
  /** After an unknown outcome the issue button becomes an explicit new action. */
  outcomeUncertain: boolean
  notice: BoardNotice | null
  selectService: (service: ServiceType) => void
  refresh: (mode: RefreshMode) => void
  issue: (service: ServiceType) => void
  reset: () => void
  /** One read-only GET that updates the board; resolves with the shown snapshot, or null if it failed. */
  revalidate: () => Promise<QueueSnapshot | null>
  /**
   * For a long action that ends in a side effect (saving the ticket PDF). Call it when the action starts; the returned
   * check reads the latest local state synchronously and is true only while `p` is still the personal ticket, it is
   * current in the last applied snapshot, the last GET did not fail, and no issue or reset has started since — whatever
   * that request's result. A reset by someone else after the last GET cannot be seen here.
   */
  guardTicket: (p: PersonalTicket) => () => boolean
}

export function useQueueBoard(): QueueBoard {
  const [snapshot, setSnapshot] = useState<QueueSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<BusyAction>(null)
  const [selectedService, setSelectedService] = useState<ServiceType>('Currency')
  const [issueState, setIssueState] = useState<IssueState>({ kind: 'idle' })
  const [personal, setPersonal] = useState<PersonalTicket | null>(null)
  const [outcomeUncertain, setOutcomeUncertain] = useState(false)
  const [notice, setNotice] = useState<BoardNotice | null>(null)

  // Synchronous guards: a double click or repeated Enter must never send a
  // second POST, even before React re-renders the disabled button.
  const mutationInFlight = useRef(false)
  const loadsInFlight = useRef(0)
  const snapshotRef = useRef<QueueSnapshot | null>(null)
  const personalRef = useRef<PersonalTicket | null>(null)
  const confirmations = useRef(0)
  // Incremented when an issue or reset request starts: a long action started earlier must not finish on old data.
  const mutationsStarted = useRef(0)
  // The last GET failed (the shown snapshot may be outdated); cleared when a snapshot is applied.
  const staleRef = useRef(false)
  // A response is applied only if no request started later has been applied.
  const requestSeq = useRef(0)
  const appliedSeq = useRef(0)

  const applySnapshot = useCallback((seq: number, next: QueueSnapshot): boolean => {
    if (seq < appliedSeq.current) return false
    appliedSeq.current = seq
    snapshotRef.current = next
    staleRef.current = false
    setSnapshot(next)
    setLoadError(null)
    return true
  }, [])

  const runRefresh = useCallback(
    async (mode: InternalRefreshMode): Promise<boolean> => {
      if (mode === 'if-empty' && snapshotRef.current !== null) return false
      if (mode === 'auto' || mode === 'if-empty') {
        if (loadsInFlight.current > 0 || mutationInFlight.current) return false
      }
      if (mode === 'manual' && mutationInFlight.current) return false
      // A re-check while an issue/reset is pending could overtake its 201/200 snapshot: refuse it.
      if (mode === 'verify' && mutationInFlight.current) return false

      const seq = ++requestSeq.current
      loadsInFlight.current += 1
      setLoading(true)
      if (mode === 'manual') setNotice({ tone: 'info', text: 'Оновлюємо стан черги…' })

      let result: QueueLoadResult
      try {
        result = await fetchQueue()
      } catch {
        result = { ok: false, reason: 'немає з’єднання з сервером' }
      }

      loadsInFlight.current -= 1
      setLoading(loadsInFlight.current > 0)

      if (result.ok) {
        applySnapshot(seq, result.snapshot)
        if (mode === 'manual') setNotice({ tone: 'success', text: 'Стан черги оновлено з сервера.' })
        return true
      }

      // A failure of an older request is irrelevant once newer data is shown.
      if (seq > appliedSeq.current) {
        staleRef.current = true
        setLoadError(result.reason)
      }
      if (mode === 'manual') setNotice(null)
      return false
    },
    [applySnapshot],
  )

  const refresh = useCallback(
    (mode: RefreshMode) => {
      void runRefresh(mode)
    },
    [runRefresh],
  )

  const revalidate = useCallback(async (): Promise<QueueSnapshot | null> => {
    const ok = await runRefresh('verify')
    return ok ? snapshotRef.current : null
  }, [runRefresh])

  const guardTicket = useCallback((p: PersonalTicket): (() => boolean) => {
    const started = mutationsStarted.current
    return () =>
      personalRef.current === p &&
      mutationsStarted.current === started &&
      !mutationInFlight.current &&
      !staleRef.current &&
      personalStatus(p, snapshotRef.current) === 'current'
  }, [])

  const issue = useCallback(
    (service: ServiceType) => {
      if (mutationInFlight.current || snapshotRef.current === null) return
      mutationInFlight.current = true
      mutationsStarted.current += 1
      const seq = ++requestSeq.current
      setBusy('issue')
      setIssueState({ kind: 'pending' })
      setNotice(null)

      void (async () => {
        let result: IssueResult
        try {
          result = await issueTicket(service)
        } catch {
          result = { kind: 'unknown', reason: 'network' }
        }
        mutationInFlight.current = false
        setBusy(null)

        switch (result.kind) {
          case 'success':
            applySnapshot(seq, result.queue)
            personalRef.current = {
              ticket: result.ticket,
              demoSessionId: result.queue.demoSessionId ?? null,
              confirmation: ++confirmations.current,
            }
            setPersonal(personalRef.current)
            setOutcomeUncertain(false)
            setIssueState({ kind: 'success' })
            return
          case 'rejected':
            // Explicit refusal: no local ticket, confirmed snapshot unchanged.
            setIssueState({ kind: 'rejected', code: result.code, message: result.message })
            return
          case 'unknown': {
            // Never retry the POST. One read-only GET shows the shared state,
            // which does not prove which request changed it.
            setOutcomeUncertain(true)
            setIssueState({ kind: 'unknown', reason: result.reason, refresh: 'pending' })
            const ok = await runRefresh('follow-up')
            setIssueState((prev) =>
              prev.kind === 'unknown' ? { ...prev, refresh: ok ? 'done' : 'failed' } : prev,
            )
            return
          }
        }
      })()
    },
    [applySnapshot, runRefresh],
  )

  const reset = useCallback(() => {
    if (mutationInFlight.current || snapshotRef.current === null) return
    mutationInFlight.current = true
    mutationsStarted.current += 1
    const seq = ++requestSeq.current
    setBusy('reset')
    setNotice({ tone: 'info', text: 'Скидаємо демо…' })

    void (async () => {
      let result: ResetResult
      try {
        result = await resetDemo()
      } catch {
        result = { kind: 'unknown', reason: 'network' }
      }
      mutationInFlight.current = false
      setBusy(null)

      if (result.kind === 'success') {
        applySnapshot(seq, result.queue)
        // The demo was reset: no personal ticket and no pending uncertainty remain.
        personalRef.current = null
        setPersonal(null)
        setOutcomeUncertain(false)
        setIssueState({ kind: 'idle' })
        setNotice({
          tone: 'success',
          text: 'Демо скинуто. Черга повернулася до початкового стану, журнал порожній.',
        })
        return
      }

      const failure: BoardNotice =
        result.kind === 'rejected'
          ? {
              tone: 'error',
              text: `Демо не скинуто: ${result.message ?? `сервер повернув код ${result.status}`}`,
            }
          : {
              tone: 'warning',
              text: 'Результат скидання невідомий: демо могло бути скинуте або ні.',
            }
      setNotice({ ...failure, detail: 'Перевіряємо поточний стан черги на сервері…' })
      const ok = await runRefresh('follow-up')
      setNotice((prev) =>
        prev && prev.text === failure.text
          ? {
              ...failure,
              detail: ok
                ? 'Нижче показано поточний стан черги з сервера.'
                : 'Не вдалося отримати поточний стан черги. Натисніть «Оновити».',
            }
          : prev,
      )
    })()
  }, [applySnapshot, runRefresh])

  return {
    snapshot,
    loading,
    loadError,
    busy,
    selectedService,
    issueState,
    personal,
    outcomeUncertain,
    notice,
    selectService: setSelectedService,
    refresh,
    issue,
    reset,
    revalidate,
    guardTicket,
  }
}
