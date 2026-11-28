import { useEffect, useRef, useState } from 'react'
import { fetchComparison, type ComparisonResult, type GroupTotals, type StrategyResult } from '../api'
import { describeDuration, formatMinutesClock, formatNullableMinutes, formatNullableSeconds, formatWindow } from '../format'
import { serviceLetter, serviceShortLabel } from '../labels'
import { ActionButton } from './ActionButton'

// Static description of each policy (not results). Results come from the API.
const STRATEGY_INFO: Record<string, { name: string; short: string; rules: string }> = {
  A: {
    name: 'Резерв валютних вікон',
    short: 'Резерв FX',
    rules: 'Звичайні: 02, 03, 05. Валютні: 01, 04.',
  },
  B: {
    name: 'Найраніше придатне вікно',
    short: 'Найраніше придатне',
    rules: 'Звичайні: всі 5. Валютні: 01, 04.',
  },
}

const strategyInfo = (id: string) =>
  STRATEGY_INFO[id] ?? { name: `Стратегія ${id}`, short: id, rules: '' }

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; reason: string; retrying: boolean }
  | { kind: 'ready'; data: ComparisonResult }

export function Comparison() {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const headingRef = useRef<HTMLHeadingElement>(null)
  const retried = useRef(false)

  // A fresh, independent calculation on every open of the tab (and on F5).
  // Read-only: the live queue is never touched from this page.
  useEffect(() => {
    const controller = new AbortController()
    // While retrying, keep the error panel (and its focused button) on screen.
    setState((prev) => (prev.kind === 'error' ? { ...prev, retrying: true } : { kind: 'loading' }))
    void fetchComparison(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setState(
        result.ok
          ? { kind: 'ready', data: result.data }
          : { kind: 'error', reason: result.reason, retrying: false },
      )
    })
    return () => controller.abort()
  }, [attempt])

  // After a successful retry the retry button disappears; move focus to the
  // page heading instead of letting it fall to the body.
  useEffect(() => {
    if (state.kind !== 'ready' || !retried.current) return
    retried.current = false
    const active = document.activeElement
    if (active === null || active === document.body) headingRef.current?.focus()
  }, [state])

  return (
    <>
      <div className="page-head">
        <div className="page-head-text">
          <p className="eyebrow">Розширення C / демо</p>
          <h1 ref={headingRef} tabIndex={-1}>
            Порівняння стратегій
          </h1>
          <p className="lead">
            Один сценарій
            {state.kind === 'ready' ? `: ${state.data.order.length} клієнтів` : ''}, однаковий
            порядок. Показники очікування до початку послуги (хв:сек). Окремий розрахунок, жива
            черга на табло не змінюється.
          </p>
        </div>
        <p className="disclaimer">Порядок обрано нами; результат залежить від порядку</p>
      </div>

      <div className="live-region" role="status" aria-live="polite">
        {state.kind === 'loading' && (
          <div className="load-panel">
            <p>Розраховуємо порівняння…</p>
          </div>
        )}
        {state.kind === 'error' && (
          <div className="load-panel load-panel-error">
            <p>
              <strong>Не вдалося отримати розрахунок</strong> ({state.reason}). Жива черга не
              змінювалась.{state.retrying && ' Повторюємо розрахунок…'}
            </p>
            <ActionButton
              type="button"
              className="btn btn-primary"
              inactive={state.retrying}
              onClick={() => {
                retried.current = true
                setAttempt((n) => n + 1)
              }}
            >
              Повторити розрахунок
            </ActionButton>
          </div>
        )}
      </div>

      {state.kind === 'ready' && <ComparisonView data={state.data} />}
    </>
  )
}

// ---------------------------------------------------------------------------

type Tone = 'better' | 'worse' | 'neutral'

interface Delta {
  text: string
  tone: Tone
}

const difference = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : b - a

const toneOf = (d: number): Tone => (d < 0 ? 'better' : d > 0 ? 'worse' : 'neutral')

const minutesToSeconds = (m: number | null): number | null => (m === null ? null : m * 60)

function overallDelta(d: number | null): Delta {
  if (d === null) return { text: 'Немає даних для порівняння', tone: 'neutral' }
  if (d < 0) return { text: `На ${describeDuration(-d)} менше загалом`, tone: 'better' }
  if (d > 0) return { text: `На ${describeDuration(d)} більше загалом`, tone: 'worse' }
  return { text: 'Однаково загалом', tone: 'neutral' }
}

function signedDelta(d: number | null, suffix: string, sameText: string): Delta {
  if (d === null) return { text: 'Немає даних для порівняння', tone: 'neutral' }
  if (d === 0) return { text: sameText, tone: 'neutral' }
  const sign = d > 0 ? '+' : '−'
  return { text: `${sign}${describeDuration(d)} ${suffix}`, tone: toneOf(d) }
}

function trend(d: number | null): string {
  if (d === null) return 'не визначено'
  if (d < 0) return `менше на ${describeDuration(-d)}`
  if (d > 0) return `більше на ${describeDuration(d)}`
  return 'однакове'
}

function conclusion(dAll: number | null, dFx: number | null): { text: string; tradeOff: boolean } {
  if (dAll !== null && dFx !== null && dAll < 0 && dFx > 0) {
    return {
      text: 'Висновок: стратегія B зменшує загальне середнє, але валютні клієнти очікують довше, ніж за стратегії A.',
      tradeOff: true,
    }
  }
  return {
    text: `Висновок: порівняно зі стратегією A, у стратегії B загальне середнє ${trend(dAll)}, а середнє для валютних клієнтів ${trend(dFx)}.`,
    tradeOff: false,
  }
}

interface Metric {
  id: string
  title: string
  a: number | null
  b: number | null
  delta: Delta
}

function ComparisonView({ data }: { data: ComparisonResult }) {
  const a = data.strategies.find((s) => s.id === 'A')
  const b = data.strategies.find((s) => s.id === 'B')
  if (!a || !b) return null

  const dAll = difference(a.totals.all.meanSeconds, b.totals.all.meanSeconds)
  const dFxMean = difference(a.totals.currency.meanSeconds, b.totals.currency.meanSeconds)
  const aFxMax = minutesToSeconds(a.totals.currency.maxMinutes)
  const bFxMax = minutesToSeconds(b.totals.currency.maxMinutes)
  const dFxMax = difference(aFxMax, bFxMax)

  const metrics: Metric[] = [
    {
      id: 'metric-all-mean',
      title: `Середнє очікування · всі ${a.totals.all.count}`,
      a: a.totals.all.meanSeconds,
      b: b.totals.all.meanSeconds,
      delta: overallDelta(dAll),
    },
    {
      id: 'metric-fx-mean',
      title: `Середнє очікування · ${a.totals.currency.count} FX`,
      a: a.totals.currency.meanSeconds,
      b: b.totals.currency.meanSeconds,
      delta: signedDelta(dFxMean, 'для валютних клієнтів', 'Однаково для валютних клієнтів'),
    },
    {
      id: 'metric-fx-max',
      title: 'Максимальне очікування · FX',
      a: aFxMax,
      b: bFxMax,
      delta: signedDelta(dFxMax, 'до максимального очікування FX', 'Максимальне очікування FX однакове'),
    },
  ]

  const values = metrics.flatMap((m) => [m.a, m.b]).filter((v): v is number => v !== null)
  const scaleMax = Math.max(1, ...values)
  const summary = conclusion(dAll, dFxMean)
  const durationR = data.durations.Regular
  const durationF = data.durations.Currency

  return (
    <>
      <div className="strategy-grid">
        {[a, b].map((s) => {
          const info = strategyInfo(s.id)
          return (
            <section key={s.id} className="panel strategy-card" aria-labelledby={`strategy-${s.id}`}>
              <p className="eyebrow">Стратегія {s.id}</p>
              <h2 id={`strategy-${s.id}`}>{info.name}</h2>
              <p className="strategy-rules">{info.rules}</p>
            </section>
          )
        })}
      </div>

      <section className="order-bar" aria-labelledby="order-title">
        <h2 id="order-title" className="order-title">
          {data.simulationStart} · Порядок обробки
        </h2>
        <ol className="order-chips">
          {data.order.map((type, i) => (
            <li key={i} className={`order-chip${type === 'Currency' ? ' is-fx' : ''}`}>
              <span aria-hidden="true">{serviceLetter(type)}</span>
              <span className="sr-only">{serviceShortLabel(type)}</span>
            </li>
          ))}
        </ol>
        <p className="order-legend">
          R — звичайна{durationR !== undefined ? ` (${durationR} хв)` : ''} · F — валютна
          {durationF !== undefined ? ` (${durationF} хв)` : ''}
        </p>
      </section>

      <section className="metrics-section" aria-labelledby="metrics-title">
        <h2 id="metrics-title" className="sr-only">
          Ключові показники: стратегія A проти стратегії B
        </h2>
        <div className="metric-grid">
          {metrics.map((m) => (
            <section key={m.id} className="panel metric-card" aria-labelledby={m.id}>
              <h3 id={m.id}>{m.title}</h3>
              <MetricRow label={`A · ${strategyInfo('A').short}`} value={m.a} scaleMax={scaleMax} variant="a" />
              <MetricRow label={`B · ${strategyInfo('B').short}`} value={m.b} scaleMax={scaleMax} variant="b" />
              <p className={`metric-delta tone-${m.delta.tone}`}>
                <span className="sr-only">Різниця B відносно A: </span>
                {m.delta.text}
              </p>
            </section>
          ))}
        </div>
        <p className="metric-note">Рядок під смугами — різниця стратегії B відносно A.</p>
      </section>

      <div className={`conclusion${summary.tradeOff ? ' conclusion-tradeoff' : ''}`}>
        <p className="conclusion-text">{summary.text}</p>
        <p className="conclusion-note">
          Це приклад для одного фіксованого порядку клієнтів, а не загальний висновок про те, яка
          стратегія краща.
        </p>
      </div>

      <DetailsTable strategies={[a, b]} />
      <AssignmentsTable a={a} b={b} />
    </>
  )
}

function MetricRow({
  label,
  value,
  scaleMax,
  variant,
}: {
  label: string
  value: number | null
  scaleMax: number
  variant: 'a' | 'b'
}) {
  const percent = value === null ? 0 : Math.max(0, Math.min(100, (value / scaleMax) * 100))
  return (
    <div className="metric-row">
      <div className="metric-row-head">
        <span className="metric-label">{label}</span>
        <span className="metric-value">{formatNullableSeconds(value)}</span>
      </div>
      <div className="metric-bar" aria-hidden="true">
        <div className={`metric-bar-fill fill-${variant}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}

const groupCell = (g: GroupTotals): string =>
  `${g.sumMinutes} / ${g.count} / ${formatNullableSeconds(g.meanSeconds)}`

function DetailsTable({ strategies }: { strategies: StrategyResult[] }) {
  return (
    <section className="panel" aria-labelledby="details-title">
      <div className="panel-head">
        <h2 id="details-title">Контроль розрахунку</h2>
        <p className="panel-meta">Суми у хвилинах · середні та максимуми у хв:сек · оцінки моделі</p>
      </div>
      <div className="table-scroll">
        {/* Explicit roles keep table semantics when narrow screens restyle rows as cards. */}
        <table className="data-table stack-table" role="table">
          <caption className="sr-only">
            Контроль розрахунку: сума очікувань у хвилинах, кількість клієнтів і середнє для всіх,
            звичайних (R) і валютних (FX) клієнтів, а також максимальне очікування
          </caption>
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">Стратегія</th>
              <th scope="col" role="columnheader">Всі · сума / n / сер.</th>
              <th scope="col" role="columnheader">R · сума / n / сер.</th>
              <th scope="col" role="columnheader">FX · сума / n / сер.</th>
              <th scope="col" role="columnheader">Макс. всі / R / FX</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {strategies.map((s) => (
              <tr key={s.id} role="row">
                <th scope="row" role="rowheader">
                  {s.id} · {strategyInfo(s.id).short}
                </th>
                <td role="cell" data-label="Всі · сума / n / сер.">
                  {groupCell(s.totals.all)}
                </td>
                <td role="cell" data-label="R · сума / n / сер.">
                  {groupCell(s.totals.regular)}
                </td>
                <td role="cell" data-label="FX · сума / n / сер.">
                  {groupCell(s.totals.currency)}
                </td>
                <td role="cell" data-label="Макс. всі / R / FX">
                  {formatNullableMinutes(s.totals.all.maxMinutes)} /{' '}
                  {formatNullableMinutes(s.totals.regular.maxMinutes)} /{' '}
                  {formatNullableMinutes(s.totals.currency.maxMinutes)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function AssignmentsTable({ a, b }: { a: StrategyResult; b: StrategyResult }) {
  return (
    <section className="panel" aria-labelledby="assignments-title">
      <div className="panel-head">
        <h2 id="assignments-title">Призначення клієнтів</h2>
        <p className="panel-meta">
          {a.assignments.length} клієнтів · вікно та очікування до початку (хв:сек)
        </p>
      </div>
      <div className="table-scroll">
        {/* Explicit roles keep table semantics when narrow screens restyle rows as cards. */}
        <table className="data-table stack-table" role="table">
          <caption className="sr-only">
            Призначення кожного клієнта: вікно та очікування за стратегіями A і B
          </caption>
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">Клієнт</th>
              <th scope="col" role="columnheader">Послуга</th>
              <th scope="col" role="columnheader">A · вікно</th>
              <th scope="col" role="columnheader">A · очікування</th>
              <th scope="col" role="columnheader">B · вікно</th>
              <th scope="col" role="columnheader">B · очікування</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {a.assignments.map((x, i) => {
              const y = b.assignments.find((z) => z.client === x.client) ?? b.assignments[i]
              return (
                <tr key={x.client} role="row">
                  <th scope="row" role="rowheader">
                    {x.client}
                  </th>
                  <td role="cell" data-label="Послуга" className="cell-wide">
                    {serviceShortLabel(x.serviceType)}
                  </td>
                  <td role="cell" data-label="A · вікно">
                    {formatWindow(x.windowId)}
                  </td>
                  <td role="cell" data-label="A · очікування">
                    {formatMinutesClock(x.waitMinutes)}
                  </td>
                  <td role="cell" data-label="B · вікно">
                    {y ? formatWindow(y.windowId) : '—'}
                  </td>
                  <td role="cell" data-label="B · очікування">
                    {y ? formatMinutesClock(y.waitMinutes) : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
