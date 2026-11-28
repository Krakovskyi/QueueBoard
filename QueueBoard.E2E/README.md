# QueueBoard.E2E — незалежні браузерні тести (Playwright)

Окремий тестовий пакет із власним `package-lock.json` і точною версією `@playwright/test` 1.60.0 (Chromium).
Для звичайного запуску QueueBoard він не потрібен.

- **`local`** (типовий `npm test`): Release-публікація `QueueBoard.Api` у режимі Production на `http://127.0.0.1:5080`.
  Лише тут виконуються скидання демо, негативні запити, перехоплення мережі та паралельні запити.
- **`public-smoke`** (лише явно, `npm run test:public`): короткий низькооб'ємний прогін публічної HTTPS-демонстрації.

## Запуск (з кореня репозиторію)

Перевірено: Windows 10, .NET SDK 10.0.303 (runtime 10.0.11), Node 24.22.2, npm 11.19.1.
У PowerShell, якщо політика виконання блокує `npm.ps1`, використовуйте `npm.cmd` і `npx.cmd`.

```
npm ci --prefix QueueBoard.Web
npm run build --prefix QueueBoard.Web
npm ci --prefix QueueBoard.E2E
npx --prefix QueueBoard.E2E playwright install chromium
npm test --prefix QueueBoard.E2E
```

Що робить `npm test`:

1. перевіряє, що React-збірка є в `QueueBoard.Api/wwwroot` (перші дві команди вище);
2. `dotnet publish QueueBoard.Api -c Release -o artifacts/e2e-publish` (тека в `.gitignore`);
3. запускає `dotnet artifacts/e2e-publish/QueueBoard.Api.dll` з `ASPNETCORE_ENVIRONMENT=Production` і
   `ASPNETCORE_URLS=http://127.0.0.1:5080`, проганяє тести послідовно (`workers: 1`, `retries: 0`, `forbidOnly`)
   і зупиняє сервер.

Порт 5080 має бути вільним. Прогін триває близько 1–2 хв: один тест навмисно чекає 35 с, щоб перевірити 30-секундний
тайм-аут клієнта. Результати — у `QueueBoard.E2E/test-results/` і `QueueBoard.E2E/playwright-report/`
(обидві в `.gitignore`), звіт: `npm run report --prefix QueueBoard.E2E`.

Кожен тест спершу сам скидає спільне демо через API і не залежить від порядку інших тестів. Будь-який перехід або
запит поза адресою `local` блокується й робить тест червоним; конфігурація відмовляється працювати з не-loopback адресою.

## Змінні середовища (необов'язкові)

| Змінна | Призначення |
|---|---|
| `QB_LOCAL_BASE_URL` | інша loopback-адреса, напр. `http://127.0.0.1:5180` (лише `http://127.0.0.1`, `localhost`, `[::1]`) |
| `QB_PUBLISH_DIR` | інша тека публікації (відносно кореня репозиторію) |
| `QB_SKIP_PUBLISH=1` | не публікувати знову, запустити вже опубліковану теку |
| `QB_E2E_REUSE_SERVER=1` | використати вже запущений сервер (він має бути Release-публікацією в Production) |
| `QB_E2E_OUTPUT_DIR`, `QB_E2E_REPORT_DIR` | куди складати артефакти й HTML-звіт |

## Публічний smoke (лише за явним рішенням)

```
$env:QB_PUBLIC_APP_URL = 'https://<адреса-застосунку>'
$env:QB_PUBLIC_STANDBY_URL = 'https://<адреса-сторінки-очікування>/'
npm run test:public --prefix QueueBoard.E2E
```

Без обох змінних або не з `https://` тест одразу падає й нічого не надсилає. Обмеження: дозволені лише ці два HTTPS-хости;
не більше 20 запитів до API/готовності застосунку (рахуються й перевіряються в тесті); без повторів, циклів,
некоректних чи навантажувальних запитів; скидання демо не викликається ніколи. Талони перевіряються відносно власної
відповіді 201 (FX лише 01/04, ETA і знімок узгоджені, навантаження вікна = власне очікування + 5); точні значення
B-001/B-002 — лише коли відповідь доводить, що між запитами ніхто не втрутився.

## Що покрито

| Файл | Перевірки |
|---|---|
| `tests/local/board.spec.ts` | T01, T02, T03 (2 і 4 FX, F5), T07, мітка `B-001 · CLienofBank1 (демо)` |
| `tests/local/comparison-and-contexts.spec.ts` | T08 (усі 12 пар, суми/середні/максимуми), хеш-маршрути, F5, назад/вперед; два незалежні контексти браузера |
| `tests/local/network-states.spec.ts` | очікування з одним POST, невідомий результат після 30 с, обрив з'єднання, 400 від сервера, штучний 409, ліміт 200/201 |
| `tests/local/keyboard-responsive.spec.ts` | лише клавіатура, видимий фокус, доступні імена, без горизонтальної прокрутки — 390×844 і 1440×900 |
| `tests/local/api-contract.spec.ts` | некоректні тіла (400), 413, 404, `/healthz`, 12 послідовних запитів RRRRFRRFRRFF (стратегія B), 50 паралельних запитів |
| `tests/local/exploratory.spec.ts` | скидання іншим відвідувачем і F5 під час очікування, швидке перемикання вкладок, 200 рядків журналу на 390 px |
| `tests/public/public-smoke.spec.ts` | сторінка очікування → `/healthz` → застосунок, 2 FX, порівняння C |
