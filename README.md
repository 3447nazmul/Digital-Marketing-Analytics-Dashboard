# Digital Marketing Analytics Dashboard

A free, local-first analytics dashboard for freelancers, small agencies
(1–50 clients), and small-business owners. See all your marketing numbers in
one place, understand what changed and why, and share branded reports with
clients — without a data team and without a monthly subscription.

No paid service is required to run version 1. Everything runs on your own
machine. Your marketing data stays with you.

## What it does

Three layers, one product:

1. **Human dashboard** — one screen with 5–8 key numbers (leads, cost per
   lead, cost per customer, spend vs budget, revenue by source, and more),
   plus one view per channel: Website/GA4, Google Ads, Meta Ads, Social,
   Email, and SEO. Every number shows its source and date range.
2. **AI layer** — plain-language explanations ("Meta cost per lead rose
   because frequency rose"), anomaly flags, weekly summaries, ranked
   recommendations, and ask-in-plain-words questions answered from your own
   data. Never invents numbers. Works without an AI key by falling back to
   deterministic summaries.
3. **Autonomous operation + MCP + API** — scheduled monitoring, alerts,
   weekly reports, and drafted recommendations. The system never spends
   money, never edits campaigns, and never messages clients without your
   explicit approval for that specific action. An MCP server (8 tools) and a
   REST API with webhooks connect it to n8n, spreadsheets, and AI coding
   agents.

## Get started in 3 steps

1. **Add data** — try the clearly labelled demo data first, or upload a
   CSV export (Google Ads, Meta Ads, GA4, email, SEO, CRM revenue) or enter
   numbers by hand. Live platform connections (your own OAuth apps) arrive
   in Phase 2.
2. **Set your business and goals** — name, currency, monthly budget, and one
   target per key number (for example: cost per lead under $20).
3. **Open the dashboard** — the owner overview, channel views, alerts, AI
   summary, and client-ready reports are ready.

## Run it locally

Requirements: Node.js 22+ and pnpm 9+.

```sh
pnpm install
cp .env.example .env        # fill in only what you use; no secrets in git
pnpm db:migrate             # creates data/dashboard.db
pnpm test                   # unit tests (Vitest)
```

The web app (`apps/web`), worker (`apps/worker`), and MCP server
(`apps/mcp`) land in later build parts. Until then, `pnpm dev` watches the
shared core package for type errors.

## Architecture overview

```
apps/
  web/       Next.js 15 dashboard UI, client portal, REST API (/api/v1/*)
  worker/    Autonomous scheduler (node-cron + SQLite locks)
  mcp/       MCP server: get_kpis, list_campaigns, anomaly_report,
             generate_report, ask_analytics, list_alerts,
             get_recommendations, get_activity_log
packages/
  core/      Shared domain engine: SQLite + Drizzle schema, Zod contracts,
             ingestion, KPI engine, goals/alerts, AI layer, reports,
             webhooks, Phase 2 connector scaffolds, activity log
  test-utils/ Isolated test databases + deterministic fixtures
seeds/       Demo data fixtures (90 days per channel, never mixed with real data)
tests/       Unit, integration, and end-to-end (Playwright) suites
docs/        architecture.md, rules.md (R1–R27), mcp-setup.md,
             csv-templates.md, verification-report-template.md
```

Key design rules (full list in `docs/rules.md`):

- **Demo and real data never mix** (R6). Demo data lives only in demo
  workspaces, enforced by database triggers and a query-layer guard.
- **Platform metrics stay separate** (R7). GA4 "key events" and Google Ads
  "conversions" are different definitions and are never summed together.
- **Vanity metrics are signals, not KPIs** (R8/R9). Followers, impressions,
  likes, and reach never appear as KPI cards; email open rate is a
  diagnostic only.
- **Money is integer minor units** (R11) with an ISO currency code.
  Division by zero returns null, never 0 or infinity.
- **Autonomy has hard limits** (R13–R18). Monitoring, alerting, drafting,
  and reporting are automatic. Anything that spends money, changes a
  campaign, or contacts a client needs explicit approval, and every
  autonomous action is written to an append-only activity log.
- **Honesty first** (R19–R23). No fabricated numbers or benchmarks. Missing
  data is reported as missing. Quota exhaustion degrades to deterministic
  output labelled `fallback_no_quota`. No fake "Live Sync" badges in Phase 1.

## Project status

Built in parts P1–P11 (see the build plan). P1 (foundations: database,
schemas, activity log, test harness) is complete and green. Each part ships
only after its acceptance tests pass locally — there is no CI while the
owner's GitHub account flag stands. See
`docs/verification-report-template.md` for the sign-off record.

## Licence

MIT. See `LICENSE`.
