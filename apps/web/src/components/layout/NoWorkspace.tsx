/**
 * Empty state shown by every dashboard page when no workspace exists
 * yet (P8). One click loads the labelled demo workspace; the other
 * path starts the 3-step onboarding.
 */
import { seedDemoAction } from '../../app/actions';

export default function NoWorkspace() {
  return (
    <div>
      <h1 className="page-title">No workspace yet</h1>
      <p className="page-lede">
        A workspace is one business or client. Add your first one, or
        explore the demo workspace with sample figures.
      </p>
      <p>
        <a className="btn" href="/onboarding?step=1">
          Add your first workspace
        </a>
      </p>
      <form action={seedDemoAction}>
        <button className="btn btn-secondary" type="submit">
          Explore the demo workspace
        </button>
      </form>
    </div>
  );
}
