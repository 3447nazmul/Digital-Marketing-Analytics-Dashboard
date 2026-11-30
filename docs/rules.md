# Rules — Digital Marketing Analytics Dashboard (R1–R27)

Canonical rules from §6 of the build plan (Neon plan,
`~/workspace/research_notes/digital-marketing-dashboard-neon-plan.md`).
Note: the plan's §2 file list calls this reference "R1–R35", but only 27
rules are listed in §6. 27 is correct; the R1–R35 label is a Neon
inconsistency.

## Product Rules

R1: The Owner Overview screen must display a minimum of 5 and a maximum of 8 KPI cards at any time.

R2: Onboarding must complete in exactly three user steps: add data, set business details and goals, and open the dashboard.

R3: Every channel view must roll up into the single Owner Overview without duplicating totals.

R4: White-label client portals must display only the assigned workspace's data, brand logo, and brand colors, with zero visibility into other clients or owner settings.

R5: Version 1 must run completely locally with zero mandatory paid third-party services.

## Data Rules

R6: Demo data (is_demo = 1) and real data (is_demo = 0) must never be mixed in any table, query, chart, report, API response, or MCP output.

R7: Platform-specific metrics with different definitions (such as GA4 ga4_key_events and Google Ads google_ads_conversions) must be stored, computed, and labelled under distinct names and never summed together.

R8: Vanity metrics (followers, impressions, likes, reach) must be classified as signal and never rendered as KPI cards.

R9: Email open rate must be classified and labelled as diagnostic only and never promoted to an Email KPI.

R10: Every displayed number must expose its source label(s), import batch ID(s), and exact date range on inspection.

R11: Monetary values must be stored in integer minor units with an explicit ISO currency code, and division-by-zero KPIs must return null rather than 0 or Infinity.

R12: Phase 2 live connectors must use the owner's own OAuth app credentials stored encrypted locally, with no shared broker or third-party data warehouse.

## Autonomy Rules

R13: The system may autonomously monitor data, detect anomalies, evaluate goals, draft recommendations, generate reports, and alert the owner.

R14: The system must NEVER spend money or modify budgets without explicit owner approval for that specific action.

R15: The system must NEVER pause, start, or edit any live ad campaign without explicit owner approval for that specific action.

R16: The system must NEVER send emails or messages to external clients without explicit owner approval for that action or an explicitly owner-enabled client report schedule.

R17: Every autonomous job run, alert dispatch, AI call, and approval decision must be recorded in the append-only activity_log.

R18: MCP tools must remain read-only plus draft/report generation in version 1; no MCP tool may mutate ad platforms, spend money, or message clients.

## Honesty Rules

R19: The AI layer must never fabricate numbers, campaign results, credentials, or industry benchmarks.

R20: When workspace data is insufficient to answer a plain-language question, the AI layer must explicitly state what data is missing instead of guessing.

R21: When the Gemini API key is missing, invalid, or over quota, the system must degrade gracefully to deterministic summaries and explicitly report ai_status: "fallback_no_quota", never fake AI output.

R22: Phase 1 must never display "Live Sync" or "Connected" badges for CSV, manual, or demo sources; every source must show its actual ingestion type and last-updated timestamp.

R23: Raw client PII (emails, phone numbers, street addresses) must be stripped before sending metric payloads to the Gemini API, and AI calls require workspace.ai_data_consent = 1.

## UI Rules

R24: Every screen must use plain business language and avoid unlabelled analytics jargon.

R25: When viewing a demo workspace, a persistent, non-dismissible banner must clearly state that sample demo data is active.

R26: All primary views (Overview, Channels, Goals, AI, Reports, Client Portal) must be responsive and usable on 375px mobile viewports.

R27: Any KPI breaching an active goal must display a visible warning badge and link directly to the corresponding alert.
