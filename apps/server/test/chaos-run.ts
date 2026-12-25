/** SCENARIOS=1000 SEED=1 npm run test:chaos. Runs in parallel processes and prints a summary. */
import { fork } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { emptyStats, runScenario } from './chaos';
import { startServer } from './world';

const total = Number(process.env.SCENARIOS ?? 1000);
const first = Number(process.env.SEED ?? 1);

if (process.send) {
  const { pool, app, stop } = await startServer();
  const stats = emptyStats();
  const failures: string[] = [];
  const [worker, workers] = [Number(process.argv[2]), Number(process.argv[3])];
  for (let i = worker; i < total; i += workers) {
    await runScenario(app, pool, first + i, stats).catch((error: Error) => failures.push(error.message));
  }
  await stop();
  process.send!({ stats, failures });
  process.disconnect!();
} else {
  await (await startServer()).stop(); // create the tables once
  const started = Date.now();
  const workers = Math.min(availableParallelism(), total);
  const reports = await Promise.all(Array.from({ length: workers }, (_, i) =>
    new Promise<{ stats: Record<string, number>; failures: string[] }>((resolve, reject) => {
      const child = fork(fileURLToPath(import.meta.url), [String(i), String(workers)], { execArgv: process.execArgv });
      let report: { stats: Record<string, number>; failures: string[] } | undefined;
      child.on('message', (message) => { report = message as typeof report; });
      child.on('exit', (code) => report ? resolve(report) : reject(new Error(`Worker ${i} exited with ${code}`)));
    })));
  const stats: Record<string, number> = emptyStats();
  for (const r of reports) for (const [key, value] of Object.entries(r.stats)) stats[key]! += value;
  const failures = reports.flatMap((r) => r.failures);
  console.log(JSON.stringify({ scenarios: total, firstSeed: first, failed: failures.length, seconds: Math.round((Date.now() - started) / 1000), ...stats }, null, 2));
  for (const failure of failures.slice(0, 10)) console.error(failure);
  process.exitCode = failures.length ? 1 : 0;
}
