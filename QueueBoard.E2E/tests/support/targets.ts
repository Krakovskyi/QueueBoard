// Target validation shared by playwright.config.ts and the specs.
// local: loopback HTTP only. public-smoke: explicit HTTPS allowlist from env vars.

export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:5080'

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])

function parseUrl(raw: string, variable: string): URL {
  try {
    return new URL(raw)
  } catch {
    throw new Error(`${variable} is not a valid absolute URL: "${raw}"`)
  }
}

function requireBareOrigin(url: URL, variable: string): void {
  if (url.username || url.password) throw new Error(`${variable} must not contain credentials.`)
  if (url.search || url.hash) throw new Error(`${variable} must not contain a query or fragment.`)
}

/** Base URL of the local production server. Throws unless it is http://<loopback>:<port>. */
export function resolveLocalBaseUrl(raw: string = process.env.QB_LOCAL_BASE_URL ?? DEFAULT_LOCAL_BASE_URL): string {
  const url = parseUrl(raw, 'QB_LOCAL_BASE_URL')
  requireBareOrigin(url, 'QB_LOCAL_BASE_URL')
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTNAMES.has(url.hostname)) {
    throw new Error(
      `Refusing to run the local project against "${raw}": only http://127.0.0.1, http://localhost or http://[::1] are allowed.`,
    )
  }
  if (url.pathname !== '/') throw new Error('QB_LOCAL_BASE_URL must be an origin without a path.')
  return url.origin
}

export interface PublicTargets {
  appOrigin: string
  standbyUrl: string
  allowedOrigins: ReadonlySet<string>
}

function parseHttps(raw: string | undefined, variable: string): URL {
  if (!raw || raw.trim() === '') {
    throw new Error(`Refusing to run public-smoke: ${variable} is not set (explicit https:// URL required).`)
  }
  const url = parseUrl(raw.trim(), variable)
  requireBareOrigin(url, variable)
  if (url.protocol !== 'https:') throw new Error(`Refusing to run public-smoke: ${variable} must use https://.`)
  if (LOOPBACK_HOSTNAMES.has(url.hostname)) {
    throw new Error(`Refusing to run public-smoke: ${variable} points to loopback; use the local project instead.`)
  }
  return url
}

/** Explicit allowlist for the opt-in public smoke. Throws when a variable is missing or not https. */
export function resolvePublicTargets(env: NodeJS.ProcessEnv = process.env): PublicTargets {
  const app = parseHttps(env.QB_PUBLIC_APP_URL, 'QB_PUBLIC_APP_URL')
  const standby = parseHttps(env.QB_PUBLIC_STANDBY_URL, 'QB_PUBLIC_STANDBY_URL')
  if (app.pathname !== '/') throw new Error('QB_PUBLIC_APP_URL must be an origin without a path.')
  return {
    appOrigin: app.origin,
    standbyUrl: standby.href,
    allowedOrigins: new Set([app.origin, standby.origin]),
  }
}

/** Same-origin check used to keep local tests on the loopback target. */
export function isSameOrigin(rawUrl: string, origin: string): boolean {
  if (rawUrl === 'about:blank' || rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return true
  try {
    return new URL(rawUrl).origin === origin
  } catch {
    return false
  }
}
