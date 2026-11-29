import { defineConfig, devices } from '@playwright/test'
import { resolveLocalBaseUrl } from './tests/support/targets'

// Projects:
//   local         (default `npm test`): the Release publish of QueueBoard.Api running in Production on loopback.
//                 Destructive, negative, reset and race tests run only here.
//   public-smoke  (opt-in `npm run test:public`): low-volume read/issue smoke against an explicit HTTPS
//                 allowlist from QB_PUBLIC_APP_URL / QB_PUBLIC_STANDBY_URL. Never started by `npm test`.
//   standby       (`npm run test:standby`): the static docs/standby/index.html (or QB_STANDBY_FILE) in real Chromium on
//                 an isolated fake origin with a mocked /healthz. Offline by construction; needs no local server.

// Throws for anything that is not http://127.0.0.1|localhost|[::1]:<port>.
const localBaseURL = resolveLocalBaseUrl()

function selectedProjects(argv: string[]): string[] {
  const names: string[] = []
  argv.forEach((arg, i) => {
    if (arg.startsWith('--project=')) names.push(arg.slice('--project='.length))
    else if (arg === '--project' && argv[i + 1]) names.push(argv[i + 1])
  })
  return names
}

const projectsOnCommandLine = selectedProjects(process.argv)
// The local server is needed only when no project is selected or `local` is selected explicitly:
// `--project=public-smoke` and `--project=standby` never start it.
const needsLocalServer = projectsOnCommandLine.length === 0 || projectsOnCommandLine.includes('local')

export default defineConfig({
  testDir: './tests',
  outputDir: process.env.QB_E2E_OUTPUT_DIR ?? 'test-results',
  fullyParallel: false,
  workers: 1, // one shared in-memory demo: tests reset it first and never depend on order
  retries: 0,
  forbidOnly: true,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: process.env.QB_E2E_REPORT_DIR ?? 'playwright-report', open: 'never' }],
  ],
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'local',
      testDir: './tests/local',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: localBaseURL,
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'public-smoke',
      testDir: './tests/public',
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'standby',
      testDir: './tests/standby',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        // Belt and braces next to the tests' catch-all route: any name that is not intercepted cannot resolve.
        launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND'] },
      },
    },
  ],
  webServer: needsLocalServer
    ? {
        // dotnet publish -c Release, then `dotnet <publish>/QueueBoard.Api.dll` in Production on loopback.
        command: 'node scripts/start-local-server.mjs',
        url: `${localBaseURL}/healthz`,
        timeout: 240_000,
        reuseExistingServer: process.env.QB_E2E_REUSE_SERVER === '1',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { QB_LOCAL_BASE_URL: localBaseURL },
      }
    : undefined,
})
