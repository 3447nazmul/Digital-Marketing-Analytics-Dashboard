/**
 * Settings page (P8, R24): white-label brand + budget + AI consent
 * for the workspace, plus honest environment status. API keys and
 * webhooks are P7-owned; this page shows only whether the optional
 * integrations are configured — never a secret value.
 */
import { brandThemeStyle } from '../../../lib/brand';
import DemoBadge from '../../../components/layout/DemoBadge';
import NoWorkspace from '../../../components/layout/NoWorkspace';
import BrandForm from '../../../components/settings/BrandForm';
import { loadPageContext, type SearchParams } from '../../page-context';
import { ensureDb, readWorkspaceRow } from '../../workspace-data';

export const dynamic = 'force-dynamic';

function configured(name: string): string {
  return process.env[name] !== undefined && process.env[name] !== ''
    ? 'Configured'
    : 'Not configured';
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const ctx = loadPageContext(await searchParams);
  if (ctx === null) {
    return <NoWorkspace />;
  }
  ensureDb();
  const { workspace, dataMode, theme } = ctx;
  const row = readWorkspaceRow(ensureDb(), workspace.id);
  if (row === null) {
    return <NoWorkspace />;
  }

  return (
    <div style={brandThemeStyle(theme)}>
      <h1 className="page-title">Settings — {workspace.name}</h1>
      <p className="page-lede">
        Brand, budget, and AI consent for this workspace. Changes apply
        to the dashboard, client portal, and PDF reports.
      </p>
      <DemoBadge dataMode={dataMode} />
      <BrandForm
        workspaceId={workspace.id}
        values={{
          brandLogoUrl: row.brandLogoUrl,
          brandPrimaryHex: row.brandPrimaryHex,
          brandAccentHex: row.brandAccentHex,
          monthlyBudgetCents: row.monthlyBudgetCents,
          currency: row.currency,
          timezone: row.timezone,
          aiDataConsent: row.aiDataConsent,
        }}
      />
      <section className="card" aria-label="Integration status">
        <h2>Integration status</h2>
        <table>
          <tbody>
            <tr>
              <td>AI summaries (Gemini key)</td>
              <td>{configured('GEMINI_API_KEY')}</td>
            </tr>
            <tr>
              <td>Report email (SMTP)</td>
              <td>{configured('SMTP_HOST')}</td>
            </tr>
            <tr>
              <td>OAuth encryption key</td>
              <td>{configured('OAUTH_ENCRYPTION_KEY')}</td>
            </tr>
          </tbody>
        </table>
        <p className="hint">
          API keys and webhooks are managed by the API layer. Live
          channel connectors arrive in phase 2 and need each
          platform&apos;s own OAuth app.
        </p>
      </section>
    </div>
  );
}
