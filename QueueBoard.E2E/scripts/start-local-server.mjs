// Starts the E2E target for the `local` Playwright project:
//   1. precondition: the React build exists in QueueBoard.Api/wwwroot (npm ci + npm run build --prefix QueueBoard.Web);
//   2. dotnet publish QueueBoard.Api -c Release -o <repo>/artifacts/e2e-publish (gitignored; override with QB_PUBLISH_DIR);
//   3. dotnet <publish>/QueueBoard.Api.dll with ASPNETCORE_ENVIRONMENT=Production and ASPNETCORE_URLS=<loopback base URL>.
// Playwright stops the process tree when the run ends.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const e2eDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(e2eDir, '..')
const apiProject = path.join(repoRoot, 'QueueBoard.Api', 'QueueBoard.Api.csproj')
const publishDir = path.resolve(repoRoot, process.env.QB_PUBLISH_DIR ?? path.join('artifacts', 'e2e-publish'))

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const baseUrl = new URL(process.env.QB_LOCAL_BASE_URL ?? 'http://127.0.0.1:5080')
if (baseUrl.protocol !== 'http:' || !LOOPBACK.has(baseUrl.hostname)) {
  console.error(`[e2e-server] refusing non-loopback base URL ${baseUrl.href}`)
  process.exit(2)
}

function fail(message) {
  console.error(`[e2e-server] ${message}`)
  process.exit(1)
}

if (process.env.QB_SKIP_PUBLISH !== '1') {
  if (!existsSync(path.join(repoRoot, 'QueueBoard.Api', 'wwwroot', 'index.html'))) {
    fail(
      'QueueBoard.Api/wwwroot/index.html is missing. From the repository root run first:\n' +
        '  npm ci --prefix QueueBoard.Web\n' +
        '  npm run build --prefix QueueBoard.Web',
    )
  }
  console.log(`[e2e-server] dotnet publish (Release) -> ${path.relative(repoRoot, publishDir) || publishDir}`)
  const publish = spawnSync('dotnet', ['publish', apiProject, '-c', 'Release', '-o', publishDir, '--nologo'], {
    stdio: 'inherit',
    cwd: repoRoot,
  })
  if (publish.error) fail(`could not start dotnet: ${publish.error.message}`)
  if (publish.status !== 0) fail(`dotnet publish failed with exit code ${publish.status}`)
}

const dll = path.join(publishDir, 'QueueBoard.Api.dll')
if (!existsSync(dll)) fail(`${dll} not found (publish first or unset QB_SKIP_PUBLISH).`)
if (!existsSync(path.join(publishDir, 'wwwroot', 'index.html'))) fail('the publish output has no wwwroot/index.html (React build missing).')

console.log(`[e2e-server] dotnet QueueBoard.Api.dll  ASPNETCORE_ENVIRONMENT=Production  ASPNETCORE_URLS=${baseUrl.origin}`)
const server = spawn('dotnet', [dll], {
  cwd: publishDir,
  stdio: 'inherit',
  env: { ...process.env, ASPNETCORE_ENVIRONMENT: 'Production', ASPNETCORE_URLS: baseUrl.origin },
})
server.on('error', (error) => fail(`could not start the server: ${error.message}`))
server.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => server.kill(signal))
}
