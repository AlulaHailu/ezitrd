'use client';
// In-app message when a signed-in page fails unexpectedly (D-144), instead of the browser's blank
// "Application error" screen. The menu and header stay; "Try again" re-renders the page.
import { useEffect } from 'react';

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset(): void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <div className="card stack" role="alert" style={{ maxWidth: 560 }}>
      <h1 className="h" style={{ fontSize: 18 }}>
        This page could not be shown
      </h1>
      <p style={{ margin: 0 }}>
        Something went wrong while showing this page. Nothing was saved by this error. Try again; if it keeps
        happening, note what you were doing and tell your administrator.
      </p>
      {error.digest && (
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>
          Reference: {error.digest}
        </p>
      )}
      <div className="row">
        <button type="button" className="btn primary" onClick={reset}>
          Try again
        </button>
        <a className="btn" href="/dashboard">
          Go to the dashboard
        </a>
      </div>
    </div>
  );
}
