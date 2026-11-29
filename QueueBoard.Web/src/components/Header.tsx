import { ROUTE_HREF, type Route } from '../useHashRoute'

const GUIDE_URL = '/guide/'

interface HeaderProps {
  route: Route
  /** Simulation clock from the latest server snapshot. */
  now: string | null
}

export function Header({ route, now }: HeaderProps) {
  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="brand">
          <span className="brand-logo" aria-hidden="true">
            Q
          </span>
          <span className="brand-text">
            <span className="brand-name">QueueBoard</span>
            <span className="brand-tagline">Електронна черга</span>
          </span>
        </div>

        <nav className="main-nav" aria-label="Розділи">
          <a
            className="nav-link"
            href={ROUTE_HREF.board}
            aria-current={route === 'board' ? 'page' : undefined}
          >
            Табло черги
          </a>
          <a
            className="nav-link"
            href={ROUTE_HREF.comparison}
            aria-current={route === 'comparison' ? 'page' : undefined}
          >
            Порівняння стратегій · C
          </a>
        </nav>

        <p className="sim-clock">
          <span className="badge">Симуляція</span>{' '}
          <span className="sim-time">{now ?? '…'}</span>
        </p>

        {/* Static HTML version of the guide, served by this app from wwwroot/guide (same content as the PDF). */}
        <a
          className="docs-button"
          href={GUIDE_URL}
          target="_blank"
          rel="noopener"
          aria-label="Документація (відкривається в новій вкладці)"
          title="Документація: що реалізовано, як запустити і перевірити"
        >
          <span aria-hidden="true">i</span>
        </a>
      </div>
      <div className="shared-notice" role="note">
        <p className="shared-notice-inner">
          <span className="notice-icon" aria-hidden="true">
            i
          </span>
          Спільне демо, дані можуть змінюватися або скидатися
        </p>
      </div>
    </header>
  )
}
