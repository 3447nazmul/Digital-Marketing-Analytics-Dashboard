export default function NotFound() {
  return (
    <div>
      <h1 className="page-title">Page not found</h1>
      <p className="page-lede">
        The page you asked for does not exist. Check the address, or go
        back to the dashboard.
      </p>
      <p>
        <a className="btn" href="/">
          Back to the dashboard
        </a>
      </p>
    </div>
  );
}
