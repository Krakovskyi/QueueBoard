import { useEffect, useRef, useState, type FormEvent } from 'react'
import { REQUEST_TIMEOUT_MS, type QueueSnapshot, type QueueWindow, type ServiceType, type Ticket, type UnknownReason } from '../api'
import { journalCsv, journalCsvFileName, saveBlob } from '../download'
import { buildTicketPdf, ticketPdfFileName } from '../ticketPdf'
import { formatMinutes, formatWindow } from '../format'
import {
  capabilityLabel,
  journalTicketLabel,
  serviceLabel,
  serviceShortLabel,
  ticketStatusLabel,
} from '../labels'
import {
  personalStatus,
  type BoardNotice,
  type IssueState,
  type PersonalStatus,
  type PersonalTicket,
  type QueueBoard,
} from '../useQueueBoard'
import { ActionButton } from './ActionButton'

interface BoardProps {
  board: QueueBoard
}

/** Confirmation of the ticket last brought into view (survives the board unmounting on a tab switch). */
let lastRevealedTicket: unknown = null

export function Board({ board }: BoardProps) {
  const { snapshot, loading, loadError, busy, notice } = board
  const hasSnapshot = snapshot !== null
  const stale = hasSnapshot && loadError !== null
  const mutationsInactive = !hasSnapshot || busy !== null
  const readInactive = loading || busy !== null
  const status = personalStatus(board.personal, snapshot)

  // A retry button disappears once the reload succeeds; keep keyboard focus
  // usable by moving it to "Оновити" instead of letting it fall to the body.
  const refreshButtonRef = useRef<HTMLButtonElement>(null)
  const focusRefreshAfterLoad = useRef(false)
  const retry = () => {
    focusRefreshAfterLoad.current = true
    board.refresh('manual')
  }
  useEffect(() => {
    if (!focusRefreshAfterLoad.current || loading) return
    focusRefreshAfterLoad.current = false
    const active = document.activeElement
    if (active === null || active === document.body) refreshButtonRef.current?.focus()
  }, [loading])

  // The ticket of this browser, while it is still in the current journal: its window is marked on the board.
  const assignedWindowId = status === 'current' && board.personal ? board.personal.ticket.windowId : null

  // A newly confirmed ticket is "printed" under the issue tiles; when that spot is outside the viewport (laptop
  // heights, phones) bring the whole ticket into view once. Focus stays on the issue button.
  const ticketSlotRef = useRef<HTMLDivElement>(null)
  const confirmation = board.issueState.kind === 'success' ? (board.personal?.confirmation ?? null) : null
  useEffect(() => {
    const slot = ticketSlotRef.current
    // Once per ticket: returning from the comparison tab remounts the board and must not scroll again.
    if (confirmation === null || slot === null || confirmation === lastRevealedTicket) return
    lastRevealedTicket = confirmation
    const box = slot.getBoundingClientRect()
    if (box.top >= 0 && box.bottom <= window.innerHeight) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    slot.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' })
  }, [confirmation])

  return (
    <div className="board">
      <div className="board-top">
        <div className="page-head">
          <div className="page-head-text">
            <p className="eyebrow">Відділення / демо</p>
            <h1>Стан черги</h1>
          </div>
          <div className="page-actions">
            <ActionButton
              ref={refreshButtonRef}
              type="button"
              className="btn btn-secondary"
              onClick={() => board.refresh('manual')}
              inactive={readInactive}
            >
              Оновити
            </ActionButton>
            <ActionButton
              type="button"
              className="btn btn-secondary"
              onClick={board.reset}
              inactive={mutationsInactive}
            >
              Скинути демо
            </ActionButton>
          </div>
        </div>

        {/* Persistent polite live region: reset / refresh results are announced. */}
        <div className="live-region" role="status" aria-live="polite">
          {notice && <NoticeBox notice={notice} />}
          {stale && (
            <div className="alert alert-warning">
              <p>
                <strong>Не вдалося оновити стан черги</strong> ({loadError}). Показано останній
                підтверджений стан.
              </p>
              <ActionButton
                type="button"
                className="btn btn-secondary btn-small"
                onClick={retry}
                inactive={readInactive}
              >
                Спробувати ще раз
              </ActionButton>
            </div>
          )}
        </div>
      </div>

      <div className="hall">
        {/* Left: the issue terminal and the printed ticket under it. Right: the board and the journal. */}
        <div className="hall-issue">
          <IssueForm
            selected={board.selectedService}
            onSelect={board.selectService}
            onIssue={board.issue}
            inactive={mutationsInactive}
            issueState={board.issueState}
            outcomeUncertain={board.outcomeUncertain}
            waitingForSnapshot={!hasSnapshot}
            personal={board.personal}
            personalStatus={status}
            windows={snapshot?.windows ?? null}
          />
          <div ref={ticketSlotRef} className="ticket-slot">
            <TicketCard
              issueState={board.issueState}
              personal={board.personal}
              status={status}
              windows={snapshot?.windows ?? null}
              now={snapshot?.now ?? null}
              stale={stale}
              busy={busy !== null}
              revalidate={board.revalidate}
              guard={board.guardTicket}
            />
          </div>
        </div>

        <div className="hall-board">
      <section className="windows-section" aria-labelledby="windows-title">
        <div className="section-head">
          <h2 id="windows-title">Вікна обслуговування</h2>
          <p className="section-meta">
            {stale
              ? 'Останній підтверджений стан'
              : 'Очікування враховує вже видані талони · смужка — порівняно з найзавантаженішим вікном'}
          </p>
        </div>
        {snapshot ? (
          <>
            <LastTicket snapshot={snapshot} />
            <ul className="window-grid">
              {snapshot.windows.map((w) => (
                <WindowCard
                  key={w.id}
                  window={w}
                  eligible={w.serviceTypes.includes(board.selectedService)}
                  assigned={w.id === assignedWindowId}
                  maxLoad={Math.max(1, ...snapshot.windows.map((x) => x.nextAvailableWaitMinutes))}
                />
              ))}
            </ul>
            {/* Plain text, not a list: the region's list items are the five windows only. */}
            <p className="window-legend">
              <span className="legend-item">
                <span className="legend-swatch legend-eligible" aria-hidden="true" />
                придатне для обраної послуги
              </span>
              <span className="legend-item">
                <span className="legend-swatch legend-other" aria-hidden="true" />
                не обслуговує обрану послугу
              </span>
              <span className="legend-item">
                <span className="legend-swatch legend-assigned" aria-hidden="true" />
                вікно вашого талона
              </span>
            </p>
          </>
        ) : (
          <div role="status" aria-live="polite">
            {loadError === null ? (
              <div className="load-panel">
                <p>Завантажуємо стан черги…</p>
              </div>
            ) : (
              <div className="load-panel load-panel-error">
                <p>
                  <strong>Не вдалося завантажити стан черги</strong> ({loadError}). Видача талонів
                  буде доступна після успішного завантаження.
                  {loading && ' Повторюємо спробу…'}
                </p>
                <ActionButton
                  type="button"
                  className="btn btn-primary"
                  onClick={retry}
                  inactive={loading}
                >
                  Спробувати ще раз
                </ActionButton>
              </div>
            )}
          </div>
        )}
      </section>

      <Journal snapshot={snapshot} stale={stale} />
        </div>
      </div>
    </div>
  )
}

/** The latest ticket of the shared journal, as a queue display shows it: number → window. */
function LastTicket({ snapshot }: { snapshot: QueueSnapshot }) {
  const last = snapshot.tickets.length > 0 ? snapshot.tickets[snapshot.tickets.length - 1] : null
  return (
    <div className={`last-ticket${last ? '' : ' is-empty'}`}>
      <p className="last-ticket-label">Останній талон</p>
      {last ? (
        <>
          <p className="last-ticket-call">
            <span className="last-ticket-number">{last.number}</span>
            <span className="last-ticket-arrow" aria-hidden="true">
              →
            </span>
            <span className="sr-only">, вікно</span> <span className="last-ticket-window">{last.windowId}</span>
          </p>
          <p className="last-ticket-meta">
            Вікно {formatWindow(last.windowId)} · очікування {formatMinutes(last.estimatedWaitMinutes)} · початок{' '}
            {last.estimatedStartAt}
          </p>
        </>
      ) : (
        <>
          <p className="last-ticket-empty">Талонів ще не видано</p>
          <p className="last-ticket-meta">Тут з’явиться номер талона і вікно, до якого він іде.</p>
        </>
      )}
    </div>
  )
}

function NoticeBox({ notice }: { notice: BoardNotice }) {
  return (
    <div className={`alert alert-${notice.tone}`}>
      <p>{notice.text}</p>
      {notice.detail && <p className="alert-detail">{notice.detail}</p>}
    </div>
  )
}

interface WindowCardProps {
  window: QueueWindow
  eligible: boolean
  /** The window of this browser's current ticket. */
  assigned: boolean
  /** Largest nextAvailableWaitMinutes among the windows (scale of the relative meter). */
  maxLoad: number
}

function WindowCard({ window: w, eligible, assigned, maxLoad }: WindowCardProps) {
  const titleId = `window-${w.id}-title`
  const load = w.nextAvailableWaitMinutes
  const share = Math.max(4, Math.round((load / maxLoad) * 100))
  return (
    <li
      className={`window-card${eligible ? ' is-eligible' : ''}${assigned ? ' is-assigned' : ''}`}
      aria-labelledby={titleId}
    >
      <div className="window-head">
        <h3 id={titleId} className="window-title">
          <span className="sr-only">Вікно </span>
          {formatWindow(w.id)}
        </h3>
      </div>
      <p className="chip">{capabilityLabel(w.serviceTypes)}</p>
      <p className="window-wait">
        <span className="window-wait-value">{formatMinutes(w.nextAvailableWaitMinutes)}</span>{' '}
        <span className="window-wait-label">Очікування нового клієнта</span>
      </p>
      <div
        className={`load-meter${eligible ? ' is-eligible' : ''}`}
        role="meter"
        aria-label={`Навантаження вікна ${w.id}`}
        aria-valuemin={0}
        aria-valuemax={maxLoad}
        aria-valuenow={load}
        aria-valuetext={`${formatMinutes(load)}; найбільше серед вікон — ${formatMinutes(maxLoad)}`}
      >
        <span style={{ width: `${share}%` }} />
      </div>
      <p className="window-count">У черзі: {w.waitingTicketCount}</p>
      <p className="window-current">
        Поточна операція:{' '}
        <span className="nowrap">ще {formatMinutes(w.currentOperationRemainingMinutes)}</span>
      </p>
      <p className={`window-eligibility${eligible ? ' is-eligible' : ''}`}>
        {eligible ? (
          <>
            <span aria-hidden="true">✓ </span>Придатне для обраної послуги
          </>
        ) : (
          'Не обслуговує обрану послугу'
        )}
      </p>
      {assigned && <p className="window-assigned">Ваше вікно</p>}
    </li>
  )
}

const SERVICE_OPTIONS: ReadonlyArray<{ value: ServiceType; hint: string }> = [
  { value: 'Regular', hint: 'Близько 3 хв' },
  { value: 'Currency', hint: 'Близько 5 хв' },
]

/** Where a service can go, from the server's window list: "будь-яке вікно" or "вікна 01, 04". */
function windowsHint(service: ServiceType, windows: QueueWindow[] | null): string {
  if (windows === null) return ''
  const ids = windows.filter((w) => w.serviceTypes.includes(service)).map((w) => w.id)
  if (ids.length === 0) return ''
  if (ids.length === windows.length) return ' · будь-яке вікно'
  return ids.length === 1 ? ` · вікно ${ids[0]}` : ` · вікна ${ids.join(', ')}`
}

/** Line icons for the two service tiles (decorative: the tile text names the service). */
function ServiceIcon({ service }: { service: ServiceType }) {
  return (
    <svg className="service-icon" aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {service === 'Currency' ? (
        <>
          <path d="M4 8h13l-3-3" />
          <path d="M20 16H7l3 3" />
        </>
      ) : (
        <>
          <rect x="4" y="3" width="16" height="18" rx="1" />
          <path d="M8 8h8" />
          <path d="M8 12h8" />
          <path d="M8 16h5" />
        </>
      )}
    </svg>
  )
}

interface IssueFormProps {
  selected: ServiceType
  onSelect: (service: ServiceType) => void
  onIssue: (service: ServiceType) => void
  inactive: boolean
  issueState: IssueState
  outcomeUncertain: boolean
  waitingForSnapshot: boolean
  personal: PersonalTicket | null
  personalStatus: PersonalStatus
  windows: QueueWindow[] | null
}

function IssueForm(props: IssueFormProps) {
  const { selected, onSelect, onIssue, inactive, issueState, outcomeUncertain, windows } = props

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inactive) return
    onIssue(selected)
  }

  return (
    <section className="panel issue-panel" aria-labelledby="issue-title">
      <h2 id="issue-title">Видача талона</h2>
      <p className="panel-lead">Оберіть послугу — вікно призначається автоматично.</p>
      <form onSubmit={submit} noValidate>
        <fieldset className="service-options">
          <legend className="sr-only">Послуга</legend>
          {SERVICE_OPTIONS.map((option) => (
            <label key={option.value} className={`service-option service-option-${option.value.toLowerCase()}`}>
              <input
                type="radio"
                name="serviceType"
                value={option.value}
                checked={selected === option.value}
                onChange={() => onSelect(option.value)}
              />
              <ServiceIcon service={option.value} />
              <span className="service-text">
                <span className="service-name">{serviceLabel(option.value)}</span>{' '}
                <span className="service-hint">
                  {option.hint}
                  {windowsHint(option.value, windows)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <ActionButton type="submit" className="btn btn-primary btn-block btn-issue" inactive={inactive}>
          {outcomeUncertain ? 'Видати новий талон' : 'Видати талон'}
        </ActionButton>
        <p className="form-note">Правило: найраніше придатне вікно, за рівності — менший номер.</p>
        {/* Persistent polite live region announcing the issue result. */}
        <div className="form-status-region" role="status" aria-live="polite">
          <IssueStatus
            issueState={issueState}
            personal={props.personal}
            personalStatus={props.personalStatus}
            waitingForSnapshot={props.waitingForSnapshot}
            outcomeUncertain={outcomeUncertain}
          />
        </div>
      </form>
      <a className="compare-cta" href="#/comparison">
        <span className="compare-cta-text">
          <strong>Порівняння стратегій A і B</strong> на тих самих 12 клієнтах із завдання. Розрахунок на сервері,
          табло не змінюється.
        </span>
        <svg className="compare-cta-go" aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12h15" />
          <path d="M13 6l6 6-6 6" />
        </svg>
      </a>
    </section>
  )
}

function IssueStatus({
  issueState,
  personal,
  personalStatus,
  waitingForSnapshot,
  outcomeUncertain,
}: {
  issueState: IssueState
  personal: PersonalTicket | null
  personalStatus: PersonalStatus
  waitingForSnapshot: boolean
  outcomeUncertain: boolean
}) {
  switch (issueState.kind) {
    case 'pending':
      return <p className="form-status status-info">Видаємо талон… Зачекайте на відповідь сервера.</p>
    case 'success': {
      // Once the demo was reset (or the ticket left the journal) the card explains it.
      if (personal === null || personalStatus !== 'current') return null
      const t = personal.ticket
      return (
        <p className="form-status status-success">
          Готово: {t.number}, вікно {formatWindow(t.windowId)}, очікування{' '}
          {formatMinutes(t.estimatedWaitMinutes)}.
        </p>
      )
    }
    case 'rejected':
      return (
        <div className="form-status status-error">
          <p>
            <strong>Талон не видано.</strong> {issueState.message}
          </p>
          {issueState.code === 'demo_limit_reached' && (
            <p>Кнопка «Скинути демо» вгорі сторінки звільнить місце для нових талонів.</p>
          )}
          {outcomeUncertain && (
            <p>Результат попередньої невдалої спроби залишається невідомим.</p>
          )}
        </div>
      )
    case 'unknown':
      return (
        <p className="form-status status-warning">
          <strong>Видачу не підтверджено:</strong> талон міг бути створений або ні, автоматичного
          повтору не буде.{' '}
          {issueState.refresh === 'pending'
            ? 'Перевіряємо журнал…'
            : issueState.refresh === 'done'
              ? 'Журнал оновлено. Подробиці — у картці талона.'
              : 'Журнал оновити не вдалося. Подробиці — у картці талона.'}
        </p>
      )
    case 'idle':
      return waitingForSnapshot ? (
        <p className="form-status status-muted">Видача стане доступною після завантаження черги.</p>
      ) : null
  }
}

const UNKNOWN_REASON_TEXT: Record<UnknownReason, string> = {
  timeout: 'Сервер не відповів за 30 секунд.',
  network: 'Зв’язок із сервером перервався.',
  'invalid-response': 'Сервер повернув відповідь, яку не вдалося прочитати.',
  'server-error': 'Сервер повернув помилку.',
}

const ticketSummary = (t: Ticket): string =>
  `${t.number} (${serviceLabel(t.serviceType).toLowerCase()}, вікно ${formatWindow(t.windowId)})`

interface TicketCardProps {
  issueState: IssueState
  personal: PersonalTicket | null
  status: PersonalStatus
  windows: QueueWindow[] | null
  now: string | null
  /** The last GET failed: the shown state may be outdated, so the ticket cannot be confirmed as still valid. */
  stale: boolean
  /** An issue or reset request is pending: the ticket cannot be re-checked until it finishes. */
  busy: boolean
  revalidate: () => Promise<QueueSnapshot | null>
  guard: (p: PersonalTicket) => () => boolean
}

const SERVICE_ACCUSATIVE: Record<string, string> = {
  Regular: 'Звичайну операцію',
  Currency: 'Валютну операцію',
}

interface AllocationReasonProps {
  ticket: Ticket
  windows: QueueWindow[] | null
  now: string | null
}

/** Why this window: the rule and the confirmed numbers only, no claims about other windows' loads. */
function AllocationReason({ ticket: t, windows, now }: AllocationReasonProps) {
  const eligible = (windows ?? [])
    .filter((w) => w.serviceTypes.includes(t.serviceType))
    .map((w) => formatWindow(w.id))
  const assigned = (windows ?? []).find((w) => w.id === t.windowId)
  const who =
    eligible.length === 0
      ? 'придатні вікна'
      : windows !== null && eligible.length === windows.length
        ? `усі ${eligible.length} вікон`
        : eligible.length === 1
          ? `лише вікно ${eligible[0]}`
          : `вікна ${eligible.slice(0, -1).join(', ')} і ${eligible[eligible.length - 1]}`
  return (
    <details className="ticket-why" open>
      <summary>Чому вікно {formatWindow(t.windowId)}?</summary>
      <p>
        {SERVICE_ACCUSATIVE[t.serviceType] ?? serviceLabel(t.serviceType)} обслуговують {who}. Сервер обирає з
        них те, що звільниться найраніше, а якщо таких кілька — з меншим номером. Для цього талона це{' '}
        {formatWindow(t.windowId)}: перед вами {formatMinutes(t.estimatedWaitMinutes)}.
      </p>
      <p>
        Очікування = залишок поточної операції у вікні + операції талонів, які вже стоять до нього. Початок{' '}
        {t.estimatedStartAt} = {now ?? '09:00'} (час симуляції) + {formatMinutes(t.estimatedWaitMinutes)}.
      </p>
      {assigned && (
        <p>
          Зараз навантаження вікна {formatWindow(assigned.id)} — {formatMinutes(assigned.nextAvailableWaitMinutes)}:
          стільки чекатиме наступний клієнт, якого направлять у це вікно.
        </p>
      )}
    </details>
  )
}

type PdfState = 'idle' | 'working' | 'error' | 'cancelled'

interface TicketPdfButtonProps {
  personal: PersonalTicket
  busy: boolean
  revalidate: () => Promise<QueueSnapshot | null>
  guard: (p: PersonalTicket) => () => boolean
}

/**
 * Saves the confirmed ticket as PDF. Never sends an issue request. First one read-only GET confirms the ticket is
 * still in the current demo session (another visitor may have reset it); if not, the card switches to the reset /
 * missing state and no PDF is made. The PDF itself is built only from the ticket of the 201 response.
 *
 * While the GET and the fonts are on their way anything can happen: a reset (with any result), the next ticket, an
 * unknown issue result, a refresh that shows someone else's reset or fails, leaving the board. So the file is saved
 * only if this card is still on screen, the ticket is still the current one, the last GET did not fail and no issue or
 * reset has started since the click (`guard`); otherwise nothing is saved. The fonts get the same 30 s limit as API
 * requests, so a stalled download ends in a clear error instead of an endless "Готуємо".
 */
function TicketPdfButton({ personal, busy, revalidate, guard }: TicketPdfButtonProps) {
  const [state, setState] = useState<PdfState>('idle')
  const working = useRef(false) // synchronous: a second click before the re-render starts nothing
  const operation = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      // The card left the screen (reset, next ticket, unknown result, stale state, another page): cancel, never save.
      operation.current?.abort()
      operation.current = null
    },
    [],
  )

  const download = async () => {
    if (working.current || busy) return
    working.current = true
    const stillCurrent = guard(personal)
    const op = new AbortController()
    operation.current = op
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    let outcome: PdfState = 'error'
    setState('working')
    try {
      const fresh = await revalidate()
      if (op.signal.aborted) return
      if (fresh === null) return // outcome stays 'error'
      if (personalStatus(personal, fresh) !== 'current') {
        outcome = 'idle' // the card now explains what happened
        return
      }
      if (!stillCurrent()) {
        outcome = 'cancelled'
        return
      }
      timer = setTimeout(() => {
        timedOut = true
        op.abort()
      }, REQUEST_TIMEOUT_MS)
      const bytes = await buildTicketPdf(personal, op.signal)
      if (op.signal.aborted) return
      if (!stillCurrent()) {
        outcome = 'cancelled'
        return
      }
      saveBlob(new Blob([bytes as BlobPart], { type: 'application/pdf' }), ticketPdfFileName(personal.ticket))
      outcome = 'idle'
    } catch {
      outcome = 'error'
    } finally {
      clearTimeout(timer)
      working.current = false
      if (operation.current === op) operation.current = null
      // Cancelled because the card left the screen: nothing to report (after an unmount the update is a no-op).
      setState(op.signal.aborted && !timedOut ? 'idle' : outcome)
    }
  }
  return (
    <div className="ticket-download">
      <ActionButton
        type="button"
        className="btn btn-ticket"
        onClick={() => void download()}
        inactive={state === 'working' || busy}
      >
        {state === 'working' ? 'Готуємо PDF…' : 'Завантажити талон (PDF)'}
      </ActionButton>
      <p className="ticket-download-status" role="status" aria-live="polite">
        {state === 'error' && 'Не вдалося створити PDF або перевірити, що талон ще в черзі. Талон не змінився — спробуйте ще раз.'}
        {state === 'cancelled' &&
          'PDF не збережено: поки файл готувався, почалася видача талона або скидання демо. Перевірте картку і натисніть ще раз.'}
      </p>
    </div>
  )
}

function TicketCard({ issueState, personal, status, windows, now, stale, busy, revalidate, guard }: TicketCardProps) {
  if (issueState.kind === 'unknown') {
    return (
      <section className="ticket-card ticket-card-unknown" aria-labelledby="ticket-title">
        <h2 id="ticket-title" className="ticket-eyebrow">
          Результат видачі невідомий
        </h2>
        <div className="ticket-unknown-body">
          <p>
            {UNKNOWN_REASON_TEXT[issueState.reason]} Талон міг бути створений на сервері, а міг і
            ні. Запит не повторюється автоматично.
          </p>
          <p>
            {issueState.refresh === 'pending' && 'Перевіряємо поточний журнал на сервері…'}
            {issueState.refresh === 'done' &&
              'Журнал нижче оновлено з сервера, але це не доводить, який саме запит його змінив.'}
            {issueState.refresh === 'failed' &&
              'Не вдалося оновити журнал. Натисніть «Оновити», щоб перевірити стан черги.'}
          </p>
          <p>Щоб отримати талон, натисніть «Видати новий талон» — це буде новий окремий запит.</p>
        </div>
        {personal && (
          <p className="ticket-foot">
            Останній підтверджений талон: {personal.ticket.number} · вікно{' '}
            {formatWindow(personal.ticket.windowId)}
            {status === 'reset' && ' — виданий до скидання демо, у поточному журналі його немає'}
            {status === 'missing' && ' — у поточному журналі його немає'}
          </p>
        )}
      </section>
    )
  }

  if (!personal) {
    return (
      <section className="ticket-card" aria-labelledby="ticket-title">
        <h2 id="ticket-title" className="ticket-eyebrow">
          Поточний талон
        </h2>
        <div className="ticket-empty">
          <p className="ticket-empty-title">Ще немає талона</p>
          <p>Оберіть послугу та натисніть «Видати талон».</p>
        </div>
        <p className="ticket-foot">Номер, вікно та прогноз з’являться тут.</p>
      </section>
    )
  }

  const t = personal.ticket

  if (status === 'reset') {
    return (
      <section className="ticket-card ticket-card-stale" aria-labelledby="ticket-title">
        <h2 id="ticket-title" className="ticket-eyebrow">
          Демо скинуто
        </h2>
        <div className="ticket-stale-body">
          <p className="ticket-stale-title">Ваш талон більше не в черзі</p>
          <p>
            Талон {ticketSummary(t)} було видано до того, як спільне демо скинули. У поточному
            журналі його немає; талон із таким самим номером там, якщо є, — це вже інший талон.
          </p>
          <p>Щоб стати в чергу, видайте новий талон.</p>
        </div>
      </section>
    )
  }

  if (status === 'missing') {
    return (
      <section className="ticket-card ticket-card-stale" aria-labelledby="ticket-title">
        <h2 id="ticket-title" className="ticket-eyebrow">
          Талона немає в журналі
        </h2>
        <div className="ticket-stale-body">
          <p className="ticket-stale-title">Талон не знайдено в поточній черзі</p>
          <p>
            Талона {ticketSummary(t)} немає в поточному журналі сервера — спільне демо могли
            скинути.
          </p>
          <p>Щоб стати в чергу, видайте новий талон.</p>
        </div>
      </section>
    )
  }

  return (
    <section className="ticket-card" aria-labelledby="ticket-title">
      <h2 id="ticket-title" className="ticket-eyebrow">
        Талон видано
      </h2>
      <div className="ticket-head">
        <p className="ticket-number">{t.number}</p>
        <span className="ticket-chip">{serviceLabel(t.serviceType)}</span>
      </div>
      <dl className="ticket-facts">
        <div>
          <dt>Призначене вікно</dt> <dd>{formatWindow(t.windowId)}</dd>
        </div>
        <div>
          <dt>Орієнтовне очікування</dt> <dd>{formatMinutes(t.estimatedWaitMinutes)}</dd>
        </div>
      </dl>
      <div className="ticket-foot">
        <p>Орієнтовний початок: {t.estimatedStartAt} · очікуйте виклику.</p>
        <p className="ticket-disclaimer">Прогноз до початку операції, не гарантія.</p>
      </div>
      <AllocationReason ticket={t} windows={windows} now={now} />
      {stale ? (
        <p className="ticket-download-hint">
          PDF стане доступним після успішного оновлення стану черги — зараз не можна підтвердити, що талон ще в черзі.
        </p>
      ) : (
        <TicketPdfButton
          key={personal.confirmation}
          personal={personal}
          busy={busy}
          revalidate={revalidate}
          guard={guard}
        />
      )}
    </section>
  )
}

function Journal({ snapshot, stale }: { snapshot: QueueSnapshot | null; stale: boolean }) {
  const count = snapshot?.tickets.length ?? 0
  const exportBlocked = snapshot === null || count === 0 || stale
  const exportHint =
    snapshot === null
      ? null
      : stale
        ? 'Експорт стане доступним після успішного оновлення стану.'
        : count === 0
          ? 'Експорт стане доступним після першого талона.'
          : null
  const exportCsv = () => {
    if (exportBlocked || snapshot === null) return
    saveBlob(new Blob([journalCsv(snapshot)], { type: 'text/csv;charset=utf-8' }), journalCsvFileName(snapshot))
  }
  return (
    <section className="panel journal" aria-labelledby="journal-title">
      <div className="panel-head">
        <h2 id="journal-title">Журнал талонів</h2>
        <div className="journal-tools">
          {snapshot && <p className="panel-meta">Видано: {count}</p>}
          {snapshot && (
            <ActionButton
              type="button"
              className="btn btn-secondary btn-small"
              onClick={exportCsv}
              inactive={exportBlocked}
              aria-describedby={exportHint ? 'journal-export-hint' : undefined}
            >
              Експорт журналу (CSV)
            </ActionButton>
          )}
        </div>
      </div>
      {exportHint && (
        <p id="journal-export-hint" className="journal-export-hint">
          {exportHint}
        </p>
      )}
      {snapshot === null ? (
        <p className="empty-text">Журнал з’явиться після завантаження стану черги.</p>
      ) : (
        <div className="table-wrap">
          {/* Explicit roles keep table semantics when narrow screens restyle rows as cards. */}
          <table className="data-table stack-table" role="table">
            <caption className="sr-only">Журнал талонів у порядку видачі</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Талон</th>
                <th scope="col" role="columnheader">Послуга</th>
                <th scope="col" role="columnheader">Вікно</th>
                <th scope="col" role="columnheader">Прогноз / початок</th>
                <th scope="col" role="columnheader">Статус</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {snapshot.tickets.length === 0 ? (
                <tr role="row">
                  <td role="cell" colSpan={5} className="table-empty">
                    Виданих талонів поки немає.
                  </td>
                </tr>
              ) : (
                snapshot.tickets.map((t) => (
                  <tr key={t.number} role="row">
                    <th scope="row" role="rowheader">
                      {journalTicketLabel(t.number)}
                    </th>
                    <td role="cell" data-label="Послуга">
                      {serviceShortLabel(t.serviceType)}
                    </td>
                    <td role="cell" data-label="Вікно">
                      {formatWindow(t.windowId)}
                    </td>
                    <td role="cell" data-label="Прогноз / початок">
                      {formatMinutes(t.estimatedWaitMinutes)} · {t.estimatedStartAt}
                    </td>
                    <td role="cell" data-label="Статус">
                      <span className="status-pill">{ticketStatusLabel(t.status)}</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
