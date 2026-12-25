import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app';
import { createPool, migrate, transaction, type Pool } from '../src/db';
import { nextSeq } from '../src/sync';

export const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/fieldsync_test';
export const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export type App = Awaited<ReturnType<typeof buildApp>>;

export async function startServer() {
  const pool = createPool(DATABASE_URL);
  await migrate(pool);
  const app = await buildApp(pool, { auth: { secret: 'test-secret-test-secret-test-secret', accessTtlSeconds: 900, refreshTtlDays: 30 }, pageSize: 2, loginsPerMinute: 1000 });
  return { pool, app, stop: async () => { await app.close(); await pool.end(); } };
}

export interface TestUser { id: string; name: string; username: string }

/** Every scenario gets its own site, so scenarios share a database without seeing each other. */
export async function createSite(pool: Pool, users: number, tasks: number, passwordHash = 'unused:00') {
  const siteId = randomUUID();
  return transaction(pool, async (c) => {
    await c.query("INSERT INTO sites (id, name) VALUES ($1, 'Test')", [siteId]);
    const people: TestUser[] = [];
    for (let i = 0; i < users; i++) {
      const user = { id: randomUUID(), name: `User ${i}`, username: randomUUID() };
      await c.query('INSERT INTO users (id, site_id, username, name, password_hash) VALUES ($1, $2, $3, $4, $5)', [user.id, siteId, user.username, user.name, passwordHash]);
      people.push(user);
    }
    const taskIds: string[] = [];
    for (let i = 0; i < tasks; i++) {
      const id = randomUUID();
      await c.query("INSERT INTO tasks (id, site_id, title, location, seq) VALUES ($1, $2, $3, 'Room 1', $4)", [id, siteId, `Task ${i}`, await nextSeq(c, siteId)]);
      taskIds.push(id);
    }
    return { siteId, users: people, taskIds };
  });
}

/** A real refresh token without the cost of a password hash. */
export async function grantSession(pool: Pool, user: TestUser) {
  const refreshToken = randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO refresh_tokens (hash, user_id, family, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')", [sha256(refreshToken), user.id, randomUUID()]);
  return { user: { id: user.id, name: user.name }, accessToken: 'none-yet', refreshToken };
}

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'fieldsync-'));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
