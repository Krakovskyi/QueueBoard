import { useEffect, useRef, type MouseEvent } from 'react'
import { Board } from './components/Board'
import { Comparison } from './components/Comparison'
import { Header } from './components/Header'
import { useHashRoute, type Route } from './useHashRoute'
import { useQueueBoard } from './useQueueBoard'

const PAGE_TITLES: Record<Route, string> = {
  board: 'Табло черги · QueueBoard',
  comparison: 'Порівняння стратегій · QueueBoard',
}

export function App() {
  const route = useHashRoute()
  // Board state lives here so a pending request and the last personal ticket
  // survive switching tabs while the page is open.
  const board = useQueueBoard()
  const { refresh } = board

  // The board always re-reads the shared queue when it is opened. On the
  // comparison page the queue is read once (if never loaded) for the header clock.
  useEffect(() => {
    refresh(route === 'board' ? 'auto' : 'if-empty')
  }, [route, refresh])

  const mainRef = useRef<HTMLElement>(null)
  const previousRoute = useRef(route)
  useEffect(() => {
    document.title = PAGE_TITLES[route]
    if (previousRoute.current !== route) {
      previousRoute.current = route
      mainRef.current?.focus()
    }
  }, [route])

  const skipToContent = (event: MouseEvent<HTMLAnchorElement>) => {
    // Keep the hash route intact: move focus instead of navigating to "#main".
    event.preventDefault()
    mainRef.current?.focus()
  }

  return (
    <>
      <a className="skip-link" href="#main" onClick={skipToContent}>
        Перейти до змісту
      </a>
      <Header route={route} now={board.snapshot?.now ?? null} />
      <main id="main" ref={mainRef} tabIndex={-1} className="page">
        {route === 'board' ? <Board board={board} /> : <Comparison />}
      </main>
      <footer className="app-footer">
        <p>Прогноз до початку операції, не гарантія. Час симуляції фіксовано.</p>
      </footer>
    </>
  )
}
