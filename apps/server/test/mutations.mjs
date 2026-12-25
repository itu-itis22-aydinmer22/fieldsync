/**
 * Tests the tests. Each entry plants one realistic bug in a throwaway copy of the
 * code and runs the fault scenarios (or, where marked, the unit tests) against it.
 * Every bug must be noticed.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const SYNC = 'apps/server/src/sync.ts', AUTH = 'apps/server/src/auth.ts';
const STORE = 'packages/sync-core/src/store.ts', ENGINE = 'packages/sync-core/src/engine.ts';

const mutations = [
  ['repeated requests are applied again', SYNC, 'if (seen) {', 'if (false as boolean) {',
    "[opId, who.userId, taskId, body, decision.outcome", "[crypto.randomUUID(), who.userId, taskId, body, decision.outcome"],
  ['stale note edits overwrite newer ones', SYNC, 'op.baseNoteVersion === task.noteVersion', 'true as boolean'],
  ['operations leave the outbox before the server confirms', ENGINE,
    'const { results, missingPhotos }', "for (const op of ops) await this.store.settle({ opId: op.opId, outcome: 'applied', task: null });\n      const { results, missingPhotos }"],
  ['conflicts are not shown to the user', STORE, "result.outcome !== 'applied'", 'false as boolean'],
  ['photo bytes are not checked before attaching', ENGINE, "if (op.kind === 'add_photo') await this.upload(op.photoId);", '',
    'if (results.length === 0) throw', 'if (results.length === 0 && missingPhotos.length > 0) return;\n      if (results.length === 0) throw'],
  // Needs a crash between two specific statements, so it gets more scenarios.
  [{ name: 'the cursor is saved before the rows', scenarios: 300 }, STORE, 'applyPage(page: PullPage): Promise<void> {',
    `async applyPage(page: PullPage): Promise<void> {
    await this.db.tx((t) => t.run("INSERT INTO meta (key, value) VALUES ('cursor', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [String(page.cursor)]));`],
  // Random faults rarely line up for this one; a dedicated unit test covers it.
  [{ name: 'a repeated token refresh cancels the token in use', unit: 'sign-in' }, AUTH, 'const usedChild =',
    "await c.query('UPDATE refresh_tokens SET revoked = true WHERE parent_hash = $1', [row.hash]);\n      const usedChild ="],
];

const run = async ([spec, file, ...edits]) => {
  const { name, scenarios = 60, unit } = typeof spec === 'string' ? { name: spec } : spec;
  const dir = mkdtempSync(join(tmpdir(), 'mutant-'));
  try {
    for (const part of ['apps/server', 'packages']) cpSync(join(root, part), join(dir, part), { recursive: true, filter: (p) => !p.includes('node_modules') });
    mkdirSync(join(dir, 'node_modules/@fieldsync'), { recursive: true });
    for (const entry of readdirSync(join(root, 'node_modules'))) if (entry !== '@fieldsync') symlinkSync(join(root, 'node_modules', entry), join(dir, 'node_modules', entry));
    symlinkSync(join(dir, 'packages/sync-core'), join(dir, 'node_modules/@fieldsync/sync-core'));
    let source = readFileSync(join(dir, file), 'utf8');
    for (let i = 0; i < edits.length; i += 2) {
      if (!source.includes(edits[i])) throw new Error(`Mutation "${name}" no longer matches ${file}`);
      source = source.replace(edits[i], () => edits[i + 1]);
    }
    writeFileSync(join(dir, file), source);
    const args = unit ? [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '-t', unit] : ['--import', 'tsx', 'test/chaos-run.ts'];
    const output = await new Promise((resolve) => execFile(process.execPath, args,
      { cwd: join(dir, 'apps/server'), env: { ...process.env, NO_COLOR: '1', SCENARIOS: String(scenarios) }, timeout: 120_000 },
      (_error, stdout, stderr) => resolve(stdout + stderr)));
    const failed = Number((unit ? /Tests\s+(\d+) failed/ : /"failed": (\d+)/).exec(output)?.[1] ?? 0);
    const reason = (unit ? /FAIL\s+(.*)/ : /Scenario \d+ failed: (.*)/).exec(output)?.[1] ?? output.slice(-300);
    return { name, failed, reason };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

let missed = 0;
for (const mutation of mutations) {
  const { name, failed, reason } = await run(mutation);
  if (!(failed > 0)) missed++;
  console.log(`${failed > 0 ? 'caught' : 'MISSED'}  ${name}\n        ${failed} failures, first: ${reason}`);
}
process.exitCode = missed ? 1 : 0;
