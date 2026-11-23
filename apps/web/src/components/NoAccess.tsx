export function NoAccess() {
  return (
    <div className="card stack">
      <h1>No access</h1>
      <p className="muted" style={{ margin: 0 }}>
        Your role does not allow this page. Ask an Admin of your workspace if you need it.
      </p>
    </div>
  );
}
