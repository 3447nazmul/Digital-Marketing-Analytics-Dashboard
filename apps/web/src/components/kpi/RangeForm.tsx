/**
 * Date-range picker (P8). A plain GET form — no JavaScript needed.
 * The workspace param is carried as a hidden field so changing the
 * range never switches the workspace.
 */
export default function RangeForm({
  workspaceId,
  startDate,
  endDate,
  action,
}: {
  workspaceId: string;
  startDate: string;
  endDate: string;
  action: string;
}) {
  return (
    <form action={action} method="get" className="card">
      <input type="hidden" name="workspace" value={workspaceId} />
      <div className="field">
        <label htmlFor="range-start">From</label>
        <input
          id="range-start"
          name="start_date"
          type="date"
          defaultValue={startDate}
          required
        />
      </div>
      <div className="field">
        <label htmlFor="range-end">To</label>
        <input
          id="range-end"
          name="end_date"
          type="date"
          defaultValue={endDate}
          required
        />
      </div>
      <button className="btn btn-secondary" type="submit">
        Update range
      </button>
    </form>
  );
}
