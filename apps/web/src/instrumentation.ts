// Next.js calls register() once when the server starts. The work is in instrumentation-node.ts (scheduled jobs,
// configuration check that stops a misconfigured production server, D-140 / D-145). The import sits inside the
// NEXT_RUNTIME check so the edge build leaves it out (Next.js's documented pattern).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startNodeServer } = await import('./instrumentation-node');
    await startNodeServer();
  }
}
