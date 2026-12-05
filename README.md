# AI Trading Command Centre

A personal, evidence-first trading research and execution workspace for **XAU/USD, EUR/USD, and GBP/USD**. It unifies live market quotes, technical indicators, pattern and market-structure detection, macro intelligence, deterministic risk controls, paper execution, journaling, and backtesting.

> **Research & Paper Trading Notice:** This software is a personal decision-support system. Live trading is permanently disabled in the core system by default to protect capital (`LIVE_TRADING_ENABLED=false`). Market data feeds are reference-grade, and AI outputs are interpretation tools rather than trading advice.

---

## Key Features

- **Live Market Feeds:** Real-time bid/ask quotes, spreads, and historical candlestick data across multiple timeframes (`1m` to `1wk`) for XAU/USD, EUR/USD, and GBP/USD.
- **Deterministic Technical Analysis:** Causal calculations for 8 standard indicators (SMA, EMA, RSI, MACD, ATR, Bollinger Bands, Stochastic, Volume) and 9 candlestick chart patterns with confidence scoring.
- **Market Structure Detection:** Automated swing high/low mapping, dynamic support/resistance clustering, and trend/range regime classification.
- **Macro & News Intelligence:** RSS news aggregation with ticker relevance scoring alongside high-impact economic calendar scheduling with event blackout buffers.
- **AI Analysis & Copilot:** Evidence-grounded market interpretation powered by Google Gemini, local Ollama, an OpenAI-compatible endpoint, or a deterministic facts-only local fallback. Includes prompt input sanitization.
- **Deterministic Risk Engine:** Server-side rule validation calculating position sizes from contract specifications, enforcing maximum daily loss, per-trade risk percentage, maximum leverage, minimum reward-to-risk (R:R), correlation caps, and an instant kill switch.
- **Database-Backed Paper Trading:** Idempotent order placement (`idempotencyKey`), immediate market order execution with adverse slippage and commissions, trailing stop/target tracking, live mark-to-market valuations, and account state reconciliation.
- **Trade Journal & Analytics:** Detailed trade review logging gross P&L, fees/commissions, net P&L, R-multiple outcomes, win rates, and profit factors.
- **Event-Driven Backtesting:** Historical strategy simulation with next-bar open fills, stop-first intrabar exit handling, causal indicator series, and retrospective 60/20/20 data splits. Results do not prove a future edge. Candle snapshots are retained for new runs, but replay and implementation reproducibility remain unavailable until strategy and dependency identities are verified.
- **Operational safeguards:** Session authentication with `HttpOnly` cookies, double-submit CSRF tokens, rate limits, Helmet security headers, structured Pino logging with credential redaction, audit logging, and a limited document backup/restore drill.

Paper trading and backtests share a [versioned accounting model](docs/accounting-model.md):
commissions are charged per side, spread/slippage are embedded in fills, and cash
balance is separate from marked equity. Legacy stored results are flagged, not
silently recalculated; audited historical migration remains outstanding.
Paper risk decisions use persisted exposures and server quotes; limit-order fills
and pending-order changes are revalidated. See [the risk decision policy](docs/risk-decisions.md).
Paper account mutations require MongoDB replica-set transaction support; see the
[persistence lifecycle](docs/paper-lifecycle.md) for deployment and recovery semantics.

---

## Core Principles

1. **Evidence-First:** Never fabricate prices, candles, news, calendar events, balances, or performance numbers.
2. **Provenance & Freshness:** Explicitly display data provider, symbol, timestamps, and age wherever data is shown.
3. **Deterministic Financial Logic:** Hard risk limits, lot sizing, and P&L calculations are pure deterministic TypeScript; AI never has authority to execute, modify, or cancel orders.
4. **Fail Closed:** If market data or risk parameters are unavailable, order creation and plan validation fail closed.
5. **No Look-Ahead Bias:** Backtesting operates sequentially bar-by-bar; indicators and entries strictly depend on historical or current bar close data, filling on the next bar open.

---

## Technology Stack

| Layer           | Technologies                                                |
| --------------- | ----------------------------------------------------------- |
| **Frontend**    | Next.js (App Router), React, TypeScript, CSS Variables      |
| **Backend API** | Node.js, Fastify, Zod validation                            |
| **Persistence** | MongoDB (Native Node Driver, partial unique indexes)        |
| **Charts**      | TradingView Lightweight Charts                              |
| **Logging**     | Pino structured JSON logging with sensitive field redaction |
| **Testing**     | Vitest (580+ unit and integration tests)                    |
| **Monorepo**    | npm workspaces                                              |

---

## Repository Layout

```
apps/
  api/                  Fastify REST API, risk gate, paper trading, and backtest routes
  web/                  Next.js frontend application
packages/
  ai-copilot/           AI provider abstraction (Gemini, Ollama, OpenAI-compatible, Fallback) & sanitization
  backtesting/          Event-driven backtesting engine, strategies, metrics, and data splits
  config/               Environment variable schemas, defaults, and validation
  economic-calendar/    ForexFactory calendar ingestion and time normalisation
  market-data/          Multi-source quote and candle providers, caching, and health
  news/                 RSS feed ingestion, keyword relevance scoring, and deduplication
  paper-trading/        Position tracking, P&L calculations, and order execution helpers
  risk-engine/          Position sizing, R:R calculation, and risk validation
  shared/               Cross-cutting types, constants, instrument specifications, and schemas
  technical-analysis/   Deterministic indicators, candlestick patterns, and market structure
docs/                   Architecture, decisions, security model, and operational runbooks
scripts/                Operational tools (backup/restore drill, password hasher, seed data)
```

---

## Getting Started

### Prerequisites

- **Node.js** 22+ (tested on Node 24)
- **npm** 11+
- **Docker** (for local MongoDB)

### 1. Installation & Environment Configuration

Clone the repository and install dependencies:

```bash
npm install
cp .env.example .env
```

Key environment configurations in `.env`:

- `AUTH_MODE`: Set to `disabled` for local development; use `session` for production.
- `MONGODB_URI`: MongoDB connection string (local replica set default: `mongodb://localhost:27017/?replicaSet=rs0`).
- `AI_PROVIDER`: `disabled` (offline, deterministic facts-only reports), `gemini`, `ollama`, or `openai-compatible`. Remote providers need `AI_MODEL`; Gemini and OpenAI-compatible also need `AI_API_KEY` (and `AI_BASE_URL` for OpenAI-compatible).
- `ENABLE_SCHEDULER`: Set to `true` to run background mark-to-market evaluation and ingestion.

Copilot routes are available during normal startup. Local MongoDB runs as a
single-node replica set because paper order/fill/close/reset mutations require
transactions; external MongoDB deployments must provide replica-set or sharded
transaction support. The API refuses startup against a standalone Mongo server.

#### Private local knowledge

The private library is disabled by default. To create a password hash without
putting the password in shell history, run these commands from the repository
root in an interactive terminal:

```bash
(umask 077; test -e .env.deploy.local || cp .env.deploy.example .env.deploy.local)
chmod 600 .env.deploy.local
npm run auth:hash -- --deploy-file
```

Copy the generated `AUTH_PASSWORD_HASH` from that local file into `.env`; do
not share either file. Configure `AUTH_USERNAME` and a private `SESSION_SECRET`
in `.env` as well. Then set these nonsecret local settings:

```dotenv
AUTH_MODE=session
API_HOST=127.0.0.1
API_PORT=4000
API_URL=http://localhost:4000
WEB_URL=http://localhost:3001
PRIVATE_KNOWLEDGE_ENABLED=true
PRIVATE_KNOWLEDGE_PORT=4001
```

Set `NEXT_PUBLIC_API_URL=http://localhost:4000` for the local web app if
needed. Use `localhost` for the browser and API cookie host, and choose
different ports for the web app, main API and private listener. Restart the
applications after changing configuration and sign in. For the example above,
start the API with `npm run dev -w @atc/api` and the web app with
`npm run dev -w @atc/web -- --port 3001` in separate terminals. The private listener
binds only to IPv4 loopback; session authentication, browser origin and CSRF
are required. The local machine and its configured account are the trust
boundary: other processes running as the same OS user are not isolated.
If `PORT` is set, it overrides `API_PORT` and must match the port in `API_URL`.

The application's sign-in username and password are configured separately from
MongoDB credentials. If the login page reports that authentication is disabled,
the running API has not been configured for session sign-in. Complete the
interactive setup above and restart the API from the terminal that owns it.
If the page cannot reach authentication, verify the browser address matches
`WEB_URL` exactly, including port: `localhost:3000` and `localhost:3001` are
different browser origins. Do not add a different application's origin merely to
silence a CORS error.

Uploads require rights acknowledgement and review before retrieval; search and
user-reviewed report outcomes stay local and are not sent to GPT or stored in
ordinary report history. Original files, extracted text and reviews are stored
unencrypted under `~/.atc-private-knowledge`, separately from MongoDB. Back up
both deliberately; deletion does not erase backups or guarantee secure
erasure. Changing the configured username creates a separate library; changing
the password for the same username retains the library but invalidates sessions.
Legacy sessions must sign in again.

To disable the private listener without deleting library files, set
`PRIVATE_KNOWLEDGE_ENABLED=false` and restart the API. Returning to
`AUTH_MODE=disabled` also disables private access; do not expose that
development configuration to other hosts. Keep the configured username and
protected MongoDB and private-library backups if you intend to restore access.
Changing the username creates a different owner rather than migrating records.

Text and CSV are processed locally. PDF and image uploads are temporarily
disabled because aggregate process-tree resource containment has not been
verified; use a plain text or CSV version instead. Previously stored documents
remain accessible. See [private knowledge operations](apps/api/src/knowledge/README.md)
for limits, storage recovery and security boundaries.

#### Configure OpenAI for Copilot

Set these variables in the server's private `.env` (do not commit it):

```dotenv
AI_PROVIDER=openai-compatible
AI_BASE_URL=https://api.openai.com/v1
AI_API_KEY=<your-private-openai-key>
AI_MODEL=<your-chat-completions-model>
AI_TIMEOUT_MS=60000
```

The application reads `AI_API_KEY`, not `OPENAI_API_KEY`. Select a model available
to your account that supports Chat Completions with `temperature` and `max_tokens`.
Restart the API after changing the environment. Requests may incur charges: configure
billing and spending limits with OpenAI. The application's general API rate limit is
not a spending cap; retries can create additional requests. Always use HTTPS for
remote endpoints: the compatible adapter also permits HTTP for local gateways, and
HTTP sends the API key without transport encryption.

The provider receives the analysis prompt and market evidence, including quote,
indicator, structure, news-theme and calendar context. Account, trade and journal
data are not included. Reports are research only; AI cannot execute or modify trades.
If the provider fails, Copilot labels its deterministic facts-only report and shows
a safe failure reason. Model responses may be incorrect and require independent
verification. OpenAI credentials, model access, and real connectivity require a
separate live check; automated tests use mocked provider requests.

`AI_TIMEOUT_MS` bounds each provider HTTP request (retries can take longer).
`AI_PROVIDER=disabled` prevents
model requests, not market-data fetching: facts-only reports still need quotes
and candles. Copilot requires fresh, direct, gap-free closed candles and a fresh,
direct quote; unavailable or unsuitable market data prevents the model call.
Reference quotes preserve missing bid/ask/spread as `null`; the
Copilot never invents executable prices. With MongoDB connected, successful
history writes go to `copilot_analyses`; failed writes are logged.

#### Configure separate quote and candle providers

The existing provider selections can use OANDA practice quotes and Twelve Data
candles at the same time. In the server's private `.env`, set:

```dotenv
MARKET_DATA_QUOTE_PROVIDER=oanda
MARKET_DATA_CANDLE_PROVIDER=twelvedata
MARKET_DATA_OANDA_ENVIRONMENT=practice
AI_PROVIDER=openai-compatible
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
```

Also supply `MARKET_DATA_OANDA_API_TOKEN`, `MARKET_DATA_OANDA_ACCOUNT_ID`,
`MARKET_DATA_TWELVE_DATA_API_KEY`, and `AI_API_KEY` privately. Restarting the
API activates these selections, and the scheduler may start provider requests.
This split does not provide automatic fallback. Verify account access, model
availability, pricing, source licensing, candle freshness and continuity before
relying on the data. These settings alone do not ensure Copilot's data gates pass.

### 2. Start the Local Database

Start the MongoDB container using Docker Compose:

```bash
npm run db:up
```

### 3. Run the Development Servers

Start both the API (`http://localhost:4000`) and the Web UI (`http://localhost:3000`):

```bash
npm run dev
```

### 4. Running Verification Checks

Verify the codebase across all packages:

```bash
npm run lint          # Run ESLint across monorepo
npm run typecheck     # Typecheck all packages and applications
npm test              # Run the complete Vitest test suite (586+ tests)
npm run build         # Build production API bundle and static Next.js pages
```

---

## Application Navigation

Once running locally, the following pages are accessible:

- **Dashboard / Overview (`/`):** Market summary, system health, and navigation cards.
- **Markets (`/markets`):** Live bid/ask watchlists, candlestick charts, and quote age provenance.
- **Analysis (`/analysis`):** Multi-timeframe technical indicator panels, pattern alerts, and swing structure.
- **Copilot (`/copilot`):** AI-assisted analysis and trade idea generation grounded in market evidence.
- **Planner (`/planner`):** Position size calculation and pre-trade risk constraint validation.
- **Paper Trading (`/paper`):** Simulated execution dashboard with kill-switch toggle, manual stop/target evaluator, and open order/position monitors.
- **Trade Journal (`/journal`):** Closed trade history, performance analytics (expectancy, profit factor, drawdown), and trade review notes.
- **Backtesting (`/backtests`):** Historical strategy evaluation, equity curve visualization, and descriptive retrospective split metrics.
- **Calendar (`/calendar`):** High-impact economic news releases with event blackout tracking.
- **News (`/news`):** Financial headlines with automated currency relevance tagging.
- **Tasks (`/tasks`):** Operational checklist and trade preparation task manager.

---

## Security & Operational Procedures

- **Authentication & CSRF:** In `session` mode, authentication uses an
  HttpOnly session cookie and double-submit CSRF headers on mutating requests.
  Production cookies use the `Secure` flag and require HTTPS; local development
  cookies use HTTP and must not be exposed to a network. Password hashes are
  generated using bcrypt with hidden interactive entry:
  ```bash
  npm run auth:hash -- --deploy-file
  ```
- **Document Restore Drill:** Exercise MongoDB document extraction and restored collection counts; this is not a complete or point-in-time backup, and excludes private knowledge files:
  ```bash
  npm run drill:backup
  ```
- **Kill Switch:** To instantly halt paper trading and reject all incoming orders, engage the kill switch from the `/paper` dashboard or via the API:
  ```bash
  curl -X POST http://localhost:4000/api/v1/risk/kill-switch \
    -H "Content-Type: application/json" \
    -d '{"enabled": true, "reason": "Market volatility halt"}'
  ```

---

## Documentation Index

- [System Design Architecture](docs/architecture/system-design.md)
- [Data Flow Specification](docs/architecture/data-flow.md)
- [Security Model & Threat Boundaries](docs/architecture/security-model.md)
- [Provider Evaluation & Data Policy](docs/provider-evaluation.md)
- [Backup & Recovery Runbook](docs/operations/backup-recovery.md)
- [Deployment Runbook](docs/operations/deployment.md)
- [Incident Response Guide](docs/operations/incident-response.md)
- [Testing Strategy](docs/testing/test-strategy.md)

---

## Disclaimer

Financial trading involves substantial risk of loss. Historical performance and backtested simulations do not guarantee future returns. Data feeds may contain inaccuracies or delays, and paper fills do not simulate liquidity blackouts. You are solely responsible for testing, validating, and risk-managing any trading activity.
