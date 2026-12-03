// Node.js runtime only: imported by instrumentation.ts behind `process.env.NEXT_RUNTIME === 'nodejs'`, so the edge
// build never sees process.exit. (In one file, `next dev` reported process.exit as an edge error on every request,
// and every open tab reloaded itself in a loop.)
// Starts the scheduled jobs (reminders, daily email digest, purge; D-140) in this process; JOBS_INTERVAL_MINUTES=0
// turns them off. This also loads the configuration, so a refused production setting (D-145) stops the process here
// with the list of problems, instead of a server that stays up and answers every request with 500.
export async function startNodeServer(): Promise<void> {
  try {
    const { startJobs } = await import('./server/api');
    startJobs();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
