# CSV Templates

How to prepare a CSV file for import into the Digital Marketing
Analytics Dashboard (plan section 4, rule R10/R11/R22).

## General rules (all channels)

- The **first line must be the header row**. Column names are matched
  case-insensitively, ignoring spaces, dashes, and repeated underscores:
  `Spend`, `spend`, and `Spend (USD)` do NOT match — only the names and
  aliases listed below (after normalisation) are recognised.
- **Unknown columns are rejected** with the whole file: a silently
  dropped column would hide data loss. Rename or remove extra columns
  before uploading.
- **Duplicate columns** (same name after normalisation, e.g. `Spend` and
  `spend`) reject the whole file.
- The **`date` column is required** in every file: `YYYY-MM-DD`, a real
  calendar date (2026-02-30 is rejected).
- **Money columns are in major currency units**: `spend` = 12.50 means
  $12.50. The dashboard stores integer minor units (1250 cents) — rule
  R11. Columns already suffixed `_cents` are integer minor units as-is.
  Using both spellings for the same metric in one file is an error.
- **Counts must be whole numbers** (no decimals). **Ratios** must be
  decimals in the stated range (0.45 = 45%).
- **Empty cells** mean "no value for this metric on this line" and are
  skipped. A line with no metric values at all is rejected. All-empty
  rows (blank lines) are skipped.
- A **bad line** (bad date, bad number, negative spend, out-of-range
  ratio) is rejected with its exact 1-based line number; the good lines
  still import. If **every** line is bad, nothing is imported.
- **No deduplication in v1**: re-importing the same file creates a
  second batch. The file checksum is recorded for future dedupe.
- `campaign` (name) and `campaign_id` (platform id) are optional. When
  present, rows group into one campaign per (id, name); the campaign's
  seen range spans the file's dates for that campaign. A `campaign_id`
  without a name still creates a campaign row.
- Demo seed files live in `seeds/` and follow these exact templates.

## Per-channel columns

Legend: **K** = kpi_input, **D** = diagnostic, **S** = signal (R8/R9:
signals and email open rate never become KPI cards).

### Website / GA4 — channel `ga4`

| Column | Aliases | Metric name | Unit | Class | Rules |
|---|---|---|---|---|---|
| `date` | `day` | — (row date) | — | — | required, YYYY-MM-DD |
| `sessions` | — | `sessions` | count | D | whole number ≥ 0 |
| `key_events` | — | `ga4_key_events` | count | K | whole number ≥ 0 |
| `bounce_rate` | — | `bounce_rate` | ratio | D | 0–1 |
| `organic_key_events` | — | `ga4_organic_key_events` | count | K | whole number ≥ 0 |

No campaign columns: GA4 rows are workspace-level. `ga4_conversion_rate`
is computed by the dashboard, never imported (R7: GA4 key events are
never summed with Google Ads conversions).

### Google Ads — channel `google_ads`

| Column | Aliases | Metric name | Unit | Class | Rules |
|---|---|---|---|---|---|
| `date` | `day` | — | — | — | required |
| `campaign` | `campaign_name`, `ad_campaign` | — (campaign name) | — | — | optional |
| `campaign_id` | `campaignid`, `external_id` | — (campaign id) | — | — | optional |
| `spend` | — | `spend_cents` | currency_cents | K | major units, ≥ 0 |
| `spend_cents` | — | `spend_cents` | currency_cents | K | integer minor units, ≥ 0; not with `spend` |
| `impressions` | — | `impressions` | count | S | whole number ≥ 0 |
| `clicks` | — | `clicks` | count | S | whole number ≥ 0 |
| `conversions` | — | `google_ads_conversions` | count | K | whole number ≥ 0 |

`google_ads_cost_per_qualified_conversion` is computed, never imported.

### Meta Ads — channel `meta_ads`

| Column | Aliases | Metric name | Unit | Class | Rules |
|---|---|---|---|---|---|
| `date` | `day` | — | — | — | required |
| `campaign` | `campaign_name`, `ad_campaign` | — (campaign name) | — | — | optional |
| `campaign_id` | `campaignid`, `external_id` | — (campaign id) | — | — | optional |
| `spend` | — | `spend_cents` | currency_cents | K | major units, ≥ 0 |
| `spend_cents` | — | `spend_cents` | currency_cents | K | integer minor units, ≥ 0; not with `spend` |
| `impressions` | — | `impressions` | count | S | whole number ≥ 0 |
| `reach` | — | `reach` | count | S | whole number ≥ 0 |
| `likes` | — | `likes` | count | S | whole number ≥ 0 |
| `results` | — | `meta_results` | count | K | whole number ≥ 0 |
| `frequency` | — | `frequency` | ratio | D | ≥ 0 |
| `cpm` | — | `meta_cpm` | currency_cents | D | major units, ≥ 0 |

`meta_cost_per_result` is computed, never imported.

### Social / LinkedIn — channel `social`

| Column | Aliases | Metric name | Unit | Class | Rules |
|---|---|---|---|---|---|
| `date` | `day` | — | — | — | required |
| `campaign` | `campaign_name`, `ad_campaign` | — (campaign name) | — | — | optional |
| `campaign_id` | `campaignid`, `external_id` | — (campaign id) | — | — | optional |
| `spend` | — | `spend_cents` | currency_cents | K | major units, ≥ 0 |
| `spend_cents` | — | `spend_cents` | currency_cents | K | integer minor units, ≥ 0; not with `spend` |
| `followers` | — | `followers` | count | S | whole number ≥ 0 |
| `impressions` | — | `impressions` | count | S | whole number ≥ 0 |
| `likes` | — | `likes` | count | S | whole number ≥ 0 |
| `reach` | — | `reach` | count | S | whole number ≥ 0 |
| `leads` | — | `linkedin_leads` | count | K | whole number ≥ 0 |

Followers, impressions, likes, and reach are signals (R8) and never
render as KPI cards. `linkedin_cost_per_qualified_lead` is computed.

### Email — channel `email`

| Column | Aliases | Metric name | Unit | Class | Rules |
|---|---|---|---|---|---|
| `date` | `day` | — | — | — | required |
| `campaign` | `campaign_name`, `ad_campaign` | — (campaign name) | — | — | optional |
| `campaign_id` | `campaignid`, `external_id` | — (campaign id) | — | — | optional |
| `sends` | — | `email_sends` | count | D | whole number ≥ 0 |
| `opens` | — | `email_opens` | count | D | whole number ≥ 0 |
| `open_rate` | — | `email_open_rate` | ratio | D | 0–1, diagnostic-only (R9) |
| `unique_clicks` | — | `email_unique_clicks` | count | K | whole number ≥ 0 |
| `conversions` | — | `email_conversions` | count | K | whole number ≥ 0 |
| `unsubscribes` | — | `email_unsubscribes` | count | K | whole number ≥ 0 |

### SEO / Search Console — channel `seo`

| Column | Aliases | Metric name | Unit | Class | Rules |
|---|---|---|---|---|---|
| `date` | `day` | — | — | — | required |
| `clicks` | — | `seo_non_brand_organic_clicks` | count | K | whole number ≥ 0 |
| `impressions` | — | `seo_impressions` | count | S | whole number ≥ 0 |
| `avg_position` | — | `seo_avg_position` | ratio | D | > 0 |
| `ctr` | — | `seo_ctr` | ratio | D | 0–1 |

Use **non-brand** clicks only: brand searches would flatter the SEO
number. No campaign columns.

### CRM / revenue — channel `crm_revenue`

| Column | Aliases | Metric name | Unit | Class | Rules |
|---|---|---|---|---|---|
| `date` | `day` | — | — | — | required |
| `source` | `campaign`, `campaign_name` | — (traffic source) | — | — | optional; becomes the campaign name, so revenue splits by source |
| `campaign_id` | `campaignid`, `external_id` | — (campaign id) | — | — | optional |
| `leads` | — | `leads` | count | K | whole number ≥ 0 |
| `new_customers` | — | `new_customers` | count | K | whole number ≥ 0 |
| `revenue` | — | `revenue_cents` | currency_cents | K | major units, ≥ 0 |
| `revenue_cents` | — | `revenue_cents` | currency_cents | K | integer minor units, ≥ 0; not with `revenue` |

## Example (Meta Ads)

```csv
date,campaign,spend,impressions,reach,results,frequency,likes,cpm
2026-10-01,Autumn Lead Drive,35.20,1840,1410,4,1.8,11,10.40
2026-10-02,Autumn Lead Drive,28.75,1520,1190,3,1.6,9,9.85
```

This imports 2 lines x 7 metrics = 14 metric rows, one campaign,
spend stored as 3520 and 2875 cents.
