import { useSyncExternalStore } from 'react'

export type Route = 'board' | 'comparison'

export const ROUTE_HREF: Record<Route, string> = {
  board: '#/',
  comparison: '#/comparison',
}

/** "#/comparison" (optionally with a trailing slash) -> comparison; anything else -> board. */
export function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, '').replace(/\/+$/, '')
  return path === '/comparison' ? 'comparison' : 'board'
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

const getSnapshot = (): Route => parseHash(window.location.hash)

/** Hash based navigation: survives F5 and works with back/forward. */
export function useHashRoute(): Route {
  return useSyncExternalStore(subscribe, getSnapshot, () => 'board')
}
