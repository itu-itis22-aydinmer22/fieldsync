import { randomUUID } from 'node:crypto';
import { hashPassword } from './auth';
import { transaction, type Pool } from './db';
import { nextSeq } from './sync';

const DEMO_TASKS = [
  ['Air conditioner leaking', 'Room 412', 'high'],
  ['Replace hallway light', 'Floor 3, east wing', 'normal'],
  ['Shower drain blocked', 'Room 208', 'high'],
  ['Squeaky balcony door', 'Room 517', 'low'],
  ['Check fire extinguisher date', 'Kitchen', 'normal'],
] as const;

/** Demo data for local use only. */
export async function seedDemo(pool: Pool): Promise<void> {
  if ((await pool.query('SELECT 1 FROM sites LIMIT 1')).rowCount) return;
  const password = await hashPassword('demo1234');
  await transaction(pool, async (c) => {
    const siteId = randomUUID();
    await c.query("INSERT INTO sites (id, name) VALUES ($1, 'Harbour Hotel')", [siteId]);
    for (const [username, name] of [['ada', 'Ada'], ['deniz', 'Deniz']]) {
      await c.query('INSERT INTO users (id, site_id, username, name, password_hash) VALUES ($1, $2, $3, $4, $5)', [randomUUID(), siteId, username, name, password]);
    }
    for (const [title, location, priority] of DEMO_TASKS) {
      await c.query('INSERT INTO tasks (id, site_id, title, location, priority, seq) VALUES ($1, $2, $3, $4, $5, $6)',
        [randomUUID(), siteId, title, location, priority, await nextSeq(c, siteId)]);
    }
  });
}
