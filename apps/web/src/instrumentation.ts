// Next.js calls register() once when the server starts. On the Node.js runtime it starts the scheduled jobs
// (reminders, daily email digest, purge; D-140) in this same process. JOBS_INTERVAL_MINUTES=0 turns them off.
// This also loads the configuration, so a refused production setting (D-145) stops the process here with the
// list of problems, instead of a server that stays up and answers every request with 500.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  try {
    const { startJobs } = await import('./server/api');
    startJobs();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
