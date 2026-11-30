/**
 * Persistent demo badge (P8, R25). Rendered by every data page when
 * the workspace holds sample demo data. Non-dismissible by design:
 * there is no close button and no state that can hide it.
 */
export default function DemoBadge({ dataMode }: { dataMode: 'demo' | 'real' }) {
  if (dataMode !== 'demo') {
    return null;
  }
  return (
    <p className="demo-banner" role="status">
      DEMO DATA — Sample figures only, not real business results. Add
      your own data from the Data page to see real numbers.
    </p>
  );
}
