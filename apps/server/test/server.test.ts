import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalStore, type OpResult, type Task } from '@fieldsync/sync-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth';
import { emptyStats, runScenario } from './chaos';
import { NodeSqlite } from './sqlite';
import { createSite, sha256, startServer, tempDir } from './world';

let server: Awaited<ReturnType<typeof startServer>>;
let hash: string;
beforeAll(async () => { server = await startServer(); hash = await hashPassword('correct horse'); });
afterAll(() => server.stop());

const post = async (url: string, body: object, token?: string) => {
  const res = await server.app.inject({ method: 'POST', url, payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.statusCode, body: res.json() };
};
const login = async (username: string) => (await post('/auth/login', { username, password: 'correct horse' })).body as { accessToken: string; refreshToken: string };
const push = async (token: string, ...ops: object[]) => (await post('/sync/push', { ops }, token)).body.results as OpResult[];
const refresh = (refreshToken: string) => post('/auth/refresh', { refreshToken });

async function setup() {
  const site = await createSite(server.pool, 2, 1, hash);
  const [a, b] = [await login(site.users[0]!.username), await login(site.users[1]!.username)];
  return { site, a, b, taskId: site.taskIds[0]! };
}

describe('sign-in', () => {
  it('refuses a wrong password, an unknown user and a missing token', async () => {
    const { site } = await setup();
    expect((await post('/auth/login', { username: site.users[0]!.username, password: 'nope' })).status).toBe(401);
    expect((await post('/auth/login', { username: 'nobody', password: 'nope' })).status).toBe(401);
    expect((await server.app.inject('/sync/pull?since=0')).statusCode).toBe(401);
  });

  it('accepts the old refresh token again when the response was lost', async () => {
    const { a } = await setup();
    await refresh(a.refreshToken); // the device never saw this answer
    const retry = await refresh(a.refreshToken);
    expect(retry.status).toBe(200);
    expect((await refresh(retry.body.refreshToken)).status).toBe(200);
  });

  it('keeps the device signed in when a delayed copy of an old refresh arrives', async () => {
    const { a } = await setup();
    const current = await refresh(a.refreshToken);
    await refresh(a.refreshToken); // late duplicate, answer goes nowhere
    const next = await refresh(current.body.refreshToken);
    expect(next.status).toBe(200);
    expect((await refresh(a.refreshToken)).status).toBe(401); // even later duplicate
    expect((await refresh(next.body.refreshToken)).status).toBe(200);
  });

  it('revokes the whole chain when a copied token is used', async () => {
    const { a } = await setup();
    const device = await refresh(a.refreshToken);
    const thief = await refresh(a.refreshToken);
    const next = await refresh(device.body.refreshToken);
    expect((await refresh(thief.body.refreshToken)).status).toBe(401);
    expect((await refresh(next.body.refreshToken)).status).toBe(401);
  });
});

describe('sync rules', () => {
  it('applies a repeated operation once and returns the same answer', async () => {
    const { a, taskId } = await setup();
    const op = { opId: randomUUID(), taskId, kind: 'edit_note', text: 'hello', baseNoteVersion: 0 };
    const [first] = await push(a.accessToken, op);
    const [second] = await push(a.accessToken, op);
    expect(first!.outcome).toBe('applied');
    expect(second).toEqual(first);
    expect(second!.task!.noteVersion).toBe(1);
  });

  it('gives a task to the first person who claims it', async () => {
    const { a, b, taskId } = await setup();
    const results = await Promise.all([a, b].map((s) => push(s.accessToken, { opId: randomUUID(), taskId, kind: 'claim' })));
    expect(results.map((r) => r[0]!.outcome).sort()).toEqual(['applied', 'rejected']);
  });

  it('keeps both notes when two people edit at once', async () => {
    const { a, b, taskId } = await setup();
    await push(a.accessToken, { opId: randomUUID(), taskId, kind: 'edit_note', text: 'from A', baseNoteVersion: 0 });
    const [lost] = await push(b.accessToken, { opId: randomUUID(), taskId, kind: 'edit_note', text: 'from B', baseNoteVersion: 0 });
    expect(lost).toMatchObject({ outcome: 'conflict', task: { note: 'from A' } });
    const { rows } = await server.pool.query('SELECT text FROM note_revisions WHERE task_id = $1 ORDER BY id', [taskId]);
    expect(rows.map((r) => r.text)).toEqual(['from A', 'from B']);
  });

  it('hides tasks of another site and refuses operations on them', async () => {
    const mine = await setup();
    const other = await setup();
    const pulled = await server.app.inject({ url: '/sync/pull?since=0', headers: { authorization: `Bearer ${mine.a.accessToken}` } });
    expect((pulled.json().tasks as Task[]).map((t) => t.id)).toEqual([mine.taskId]);
    const [result] = await push(mine.a.accessToken, { opId: randomUUID(), taskId: other.taskId, kind: 'claim' });
    expect(result).toMatchObject({ outcome: 'rejected', reason: 'task_not_found', task: null });
  });

  it('refuses an operation id that belongs to someone else', async () => {
    const { a, b, taskId } = await setup();
    const op = { opId: randomUUID(), taskId, kind: 'claim' };
    await push(a.accessToken, op);
    expect((await push(b.accessToken, op))[0]).toMatchObject({ outcome: 'rejected', reason: 'op_id_reused', task: null });
  });

  it('refuses a photo whose bytes do not match the checksum', async () => {
    const { a } = await setup();
    const res = await server.app.inject({ method: 'PUT', url: `/photos/${randomUUID()}`, payload: Buffer.from('broken'),
      headers: { authorization: `Bearer ${a.accessToken}`, 'content-type': 'application/octet-stream', 'x-content-sha256': sha256('original') } });
    expect(res.statusCode).toBe(422);
  });
});

it('keeps every saved operation when the process is killed with SIGKILL', async () => {
  const temp = tempDir();
  const path = join(temp.dir, 'device.db');
  const taskId = randomUUID();
  const child = fork(fileURLToPath(new URL('./kill-target.ts', import.meta.url)), [path, taskId], { execArgv: ['--import', 'tsx'], silent: true });
  const saved: string[] = [];
  child.on('message', (id) => { saved.push(id as string); if (saved.length === 200) child.kill('SIGKILL'); });
  const [, signal] = await once(child, 'exit');
  expect(signal).toBe('SIGKILL');
  const file = new NodeSqlite(path);
  const store = await LocalStore.open(file, { id: 'me', name: 'Me' }, randomUUID);
  const onDisk = new Set((await store.nextOps(1_000_000)).map((op) => op.opId));
  expect(saved.filter((id) => !onDisk.has(id))).toEqual([]);
  file.close();
  temp.remove();
});

it('loses nothing in 25 random fault scenarios', async () => {
  for (let seed = 1; seed <= 25; seed++) await runScenario(server.app, server.pool, seed, emptyStats());
});
