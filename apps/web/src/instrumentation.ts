// Next.js calls register() once when the server starts. On the Node.js runtime it starts the scheduled jobs
// (reminders, daily email digest, purge; D-140) in this same process. JOBS_INTERVAL_MINUTES=0 turns them off.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startJobs } = await import('./server/api');
  startJobs();
}
