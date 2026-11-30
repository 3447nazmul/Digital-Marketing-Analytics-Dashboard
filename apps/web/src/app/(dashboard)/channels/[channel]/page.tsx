/**
 * Channel page (P8, R1/R8/R9): KPIs first, diagnostics labelled,
 * and the e-commerce overlay only on the CRM/revenue channel.
 * Unknown channel slugs 404 through Next's notFound().
 */
import {
  channelSchema,
  getChannelReport,
  getEcommerceOverlay,
} from '@dmad/core';
import { notFound } from 'next/navigation';
import { brandThemeStyle } from '../../../../lib/brand';
import DemoBadge from '../../../../components/layout/DemoBadge';
import NoWorkspace from '../../../../components/layout/NoWorkspace';
import ChannelView from '../../../../components/channels/ChannelView';
import RangeForm from '../../../../components/kpi/RangeForm';
import { loadPageContext, type SearchParams } from '../../../page-context';
import { ensureDb } from '../../../workspace-data';

export const dynamic = 'force-dynamic';

export default async function ChannelPage({
  params,
  searchParams,
}: {
  params: Promise<{ channel: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { channel: slug } = await params;
  const parsed = channelSchema.safeParse(slug);
  if (!parsed.success) {
    notFound();
  }
  const channel = parsed.data;
  const ctx = loadPageContext(await searchParams);
  if (ctx === null) {
    return <NoWorkspace />;
  }
  const db = ensureDb();
  const { workspace, range, dataMode, theme } = ctx;
  const report = getChannelReport(db, workspace.id, channel, range);
  const ecommerce =
    channel === 'crm_revenue'
      ? getEcommerceOverlay(db, workspace.id, range)
      : null;

  return (
    <div style={brandThemeStyle(theme)}>
      <DemoBadge dataMode={dataMode} />
      <RangeForm
        workspaceId={workspace.id}
        startDate={range.start_date}
        endDate={range.end_date}
        action={`/channels/${channel}`}
      />
      <ChannelView
        report={report}
        dateRange={range}
        workspaceId={workspace.id}
        currency={workspace.currency}
        ecommerce={ecommerce}
      />
    </div>
  );
}
