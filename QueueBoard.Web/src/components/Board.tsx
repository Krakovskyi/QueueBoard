import type { FormEvent } from 'react'
import type { QueueSnapshot, QueueWindow, ServiceType, Ticket, UnknownReason } from '../api'
import { formatMinutes, formatWindow } from '../format'
import {
  capabilityLabel,
  journalTicketLabel,
  serviceLabel,
  serviceLetter,
  serviceShortLabel,
  ticketStatusLabel,
} from '../labels'
import type { BoardNotice, IssueState, QueueBoard } from '../useQueueBoard'

interface BoardProps {
  board: QueueBoard
}

export function Board({ board }: BoardProps) {
  const { snapshot, loading, loadError, busy, notice } = board
  const hasSnapshot = snapshot !== null
  const stale = hasSnapshot && loadError !== null
  const mutationsDisabled = !hasSnapshot || busy !== null

  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <p className="eyebrow">Відділення / демо</p>
          <h1>Стан черги</h1>
          <p className="lead">Оберіть послугу, щоб отримати талон і прогноз початку обслуговування.</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => board.refresh('manual')}
            disabled={loading || busy !== null}
          >
            Оновити
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={board.reset}
            disabled={mutationsDisabled}
          >
            Скинути демо
          </button>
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
            <button
              type="button"
              className="btn btn-secondary btn-small"
              onClick={() => board.refresh('manual')}
              disabled={loading || busy !== null}
            >
              Спробувати ще раз
            </button>
          </div>
        )}
      </div>

      <section className="windows-section" aria-labelledby="windows-title">
        <div className="section-head">
          <h2 id="windows-title">Вікна обслуговування</h2>
          <p className="section-meta">
            {stale ? 'Останній підтверджений стан' : 'Очікування враховує вже видані талони'}
          </p>
        </div>
        {snapshot ? (
          <ul className="window-grid">
            {snapshot.windows.map((w) => (
              <WindowCard
                key={w.id}
                window={w}
                eligible={w.serviceTypes.includes(board.selectedService)}
              />
            ))}
          </ul>
        ) : (
          <div role="status" aria-live="polite">
            {loading || loadError === null ? (
              <div className="load-panel">
                <p>Завантажуємо стан черги…</p>
              </div>
            ) : (
              <div className="load-panel load-panel-error">
                <p>
                  <strong>Не вдалося завантажити стан черги</strong> ({loadError}). Видача талонів
                  буде доступна після успішного завантаження.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => board.refresh('manual')}
                  disabled={loading}
                >
                  Спробувати ще раз
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      <div className="issue-grid">
        <IssueForm
          selected={board.selectedService}
          onSelect={board.selectService}
          onIssue={board.issue}
          disabled={mutationsDisabled}
          issueState={board.issueState}
          outcomeUncertain={board.outcomeUncertain}
          waitingForSnapshot={!hasSnapshot}
          personalTicket={board.personalTicket}
        />
        <TicketCard
          issueState={board.issueState}
          personalTicket={board.personalTicket}
          snapshot={snapshot}
        />
      </div>

      <Journal snapshot={snapshot} />
    </>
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

function WindowCard({ window: w, eligible }: { window: QueueWindow; eligible: boolean }) {
  const titleId = `window-${w.id}-title`
  const supportsCurrency = w.serviceTypes.includes('Currency')
  return (
    <li className={`window-card${eligible ? ' is-eligible' : ''}`} aria-labelledby={titleId}>
      <div className="window-head">
        <h3 id={titleId} className="window-title">
          {formatWindow(w.id)}
        </h3>
        <span className={`chip${supportsCurrency ? ' chip-accent' : ''}`}>
          {capabilityLabel(w.serviceTypes)}
        </span>
      </div>
      <p className="window-current">
        Поточна операція:{' '}
        <span className="nowrap">{formatMinutes(w.currentOperationRemainingMinutes)}</span>
      </p>
      <p className="window-wait">
        <span className="window-wait-value">{formatMinutes(w.nextAvailableWaitMinutes)}</span>{' '}
        <span className="window-wait-label">Очікування нового клієнта</span>
      </p>
      <p className="window-count">У черзі: {w.waitingTicketCount}</p>
      <p className={`window-eligibility${eligible ? ' is-eligible' : ''}`}>
        {eligible ? (
          <>
            <span aria-hidden="true">✓ </span>Придатне для обраної послуги
          </>
        ) : (
          'Не обслуговує обрану послугу'
        )}
      </p>
    </li>
  )
}

const SERVICE_OPTIONS: ReadonlyArray<{ value: ServiceType; hint: string }> = [
  { value: 'Regular', hint: 'Близько 3 хв' },
  { value: 'Currency', hint: 'Близько 5 хв' },
]

interface IssueFormProps {
  selected: ServiceType
  onSelect: (service: ServiceType) => void
  onIssue: (service: ServiceType) => void
  disabled: boolean
  issueState: IssueState
  outcomeUncertain: boolean
  waitingForSnapshot: boolean
  personalTicket: Ticket | null
}

function IssueForm(props: IssueFormProps) {
  const { selected, onSelect, onIssue, disabled, issueState, outcomeUncertain } = props

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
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
            <label key={option.value} className="service-option">
              <input
                type="radio"
                name="serviceType"
                value={option.value}
                checked={selected === option.value}
                onChange={() => onSelect(option.value)}
              />
              <span className="service-letter" aria-hidden="true">
                {serviceLetter(option.value)}
              </span>
              <span className="service-text">
                <span className="service-name">{serviceLabel(option.value)}</span>{' '}
                <span className="service-hint">{option.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <button type="submit" className="btn btn-primary btn-block" disabled={disabled}>
          {outcomeUncertain ? 'Видати новий талон' : 'Видати талон'}
        </button>
        <p className="form-note">
          Вікно призначається автоматично · стратегія: найраніше придатне вікно.
        </p>
        {/* Persistent polite live region announcing the issue result. */}
        <div className="form-status-region" role="status" aria-live="polite">
          <IssueStatus
            issueState={issueState}
            personalTicket={props.personalTicket}
            waitingForSnapshot={props.waitingForSnapshot}
            outcomeUncertain={outcomeUncertain}
          />
        </div>
      </form>
    </section>
  )
}

function IssueStatus({
  issueState,
  personalTicket,
  waitingForSnapshot,
  outcomeUncertain,
}: {
  issueState: IssueState
  personalTicket: Ticket | null
  waitingForSnapshot: boolean
  outcomeUncertain: boolean
}) {
  switch (issueState.kind) {
    case 'pending':
      return <p className="form-status status-info">Видаємо талон… Зачекайте на відповідь сервера.</p>
    case 'success':
      return (
        <p className="form-status status-success">
          {personalTicket
            ? `Готово: ${personalTicket.number}, вікно ${formatWindow(personalTicket.windowId)}, ` +
              `очікування ${formatMinutes(personalTicket.estimatedWaitMinutes)}.`
            : 'Готово.'}
        </p>
      )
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

interface TicketCardProps {
  issueState: IssueState
  personalTicket: Ticket | null
  snapshot: QueueSnapshot | null
}

function TicketCard({ issueState, personalTicket, snapshot }: TicketCardProps) {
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
        {personalTicket && (
          <p className="ticket-foot">
            Останній підтверджений талон: {personalTicket.number} · вікно{' '}
            {formatWindow(personalTicket.windowId)}
          </p>
        )}
      </section>
    )
  }

  if (!personalTicket) {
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

  const t = personalTicket
  const inJournal =
    snapshot === null ||
    snapshot.tickets.some(
      (x) =>
        x.number === t.number &&
        x.windowId === t.windowId &&
        x.serviceType === t.serviceType &&
        x.estimatedStartAt === t.estimatedStartAt,
    )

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
      <p className="ticket-foot">
        Орієнтовний початок: {t.estimatedStartAt} · очікуйте виклику.
      </p>
      {!inJournal && (
        <p className="ticket-note">
          Цього талона немає в поточному журналі сервера — спільне демо могли скинути.
        </p>
      )}
    </section>
  )
}

function Journal({ snapshot }: { snapshot: QueueSnapshot | null }) {
  return (
    <section className="panel journal" aria-labelledby="journal-title">
      <div className="panel-head">
        <h2 id="journal-title">Журнал талонів</h2>
        {snapshot && <p className="panel-meta">Видано: {snapshot.tickets.length}</p>}
      </div>
      {snapshot === null ? (
        <p className="empty-text">Журнал з’явиться після завантаження стану черги.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          aria-label="Журнал талонів (таблиця прокручується)"
          tabIndex={0}
        >
          <table className="data-table">
            <caption className="sr-only">Журнал талонів у порядку видачі</caption>
            <thead>
              <tr>
                <th scope="col">Талон</th>
                <th scope="col">Послуга</th>
                <th scope="col">Вікно</th>
                <th scope="col">Прогноз / початок</th>
                <th scope="col">Статус</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.tickets.length === 0 ? (
                <tr>
                  <td colSpan={5} className="table-empty">
                    Виданих талонів поки немає.
                  </td>
                </tr>
              ) : (
                snapshot.tickets.map((t) => (
                  <tr key={t.number}>
                    <th scope="row">{journalTicketLabel(t.number)}</th>
                    <td>{serviceShortLabel(t.serviceType)}</td>
                    <td>{formatWindow(t.windowId)}</td>
                    <td>
                      {formatMinutes(t.estimatedWaitMinutes)} · {t.estimatedStartAt}
                    </td>
                    <td>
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
