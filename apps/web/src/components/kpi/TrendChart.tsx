'use client';

/**
 * Daily spend/leads trend chart (P8). Client component: Recharts
 * renders SVG in the browser. Days with no imported data are drawn
 * with a gap in the spend series (null), never as zero spend.
 */
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface TrendDay {
  date: string;
  spend_cents: number;
  leads: number;
  cpl_cents: number | null;
  has_data: boolean;
}

export default function TrendChart({
  daily,
  currency,
}: {
  daily: TrendDay[];
  currency: string;
}) {
  const data = daily.map((day) => ({
    date: day.date.slice(5),
    spend: day.has_data ? day.spend_cents / 100 : null,
    leads: day.has_data ? day.leads : null,
  }));
  return (
    <div style={{ width: '100%', height: 280 }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="date" />
          <YAxis yAxisId="spend" orientation="left" />
          <YAxis yAxisId="leads" orientation="right" allowDecimals={false} />
          <Tooltip />
          <Legend />
          <Bar
            yAxisId="spend"
            dataKey="spend"
            name={`Spend (${currency})`}
            fill="var(--brand-primary, #E85D00)"
          />
          <Line
            yAxisId="leads"
            type="monotone"
            dataKey="leads"
            name="Leads"
            stroke="var(--brand-accent, #0F2A43)"
            strokeWidth={2}
            dot={false}
            connectNulls={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
