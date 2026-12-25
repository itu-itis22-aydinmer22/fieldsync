import type { OpOutcome, OpResult, PullPage, Task } from '@fieldsync/sync-core';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Identity } from './auth';
import { transaction, type Client, type Pool } from './db';

const base = { opId: z.uuid(), taskId: z.uuid() };
export const opSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('claim') }),
  z.object({ ...base, kind: z.literal('set_status'), status: z.enum(['in_progress', 'done']) }),
  z.object({ ...base, kind: z.literal('edit_note'), text: z.string().max(4000), baseNoteVersion: z.int().min(0) }),
  z.object({ ...base, kind: z.literal('add_photo'), photoId: z.uuid(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
]);
type ParsedOp = z.infer<typeof opSchema>;

const TASK_COLUMNS = `t.id, t.title, t.location, t.priority, t.status, t.assignee_id AS "assigneeId", u.name AS "assigneeName",
  t.note, t.note_version AS "noteVersion", t.seq,
  (SELECT count(*) FROM task_photos p WHERE p.task_id = t.id) AS "photoCount"`;
const TASK_FROM = 'FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id';

const RANK = { open: 0, in_progress: 1, done: 2 } as const;

export async function nextSeq(c: Client, siteId: string): Promise<number> {
  return (await c.query('UPDATE sites SET seq = seq + 1 WHERE id = $1 RETURNING seq', [siteId])).rows[0].seq;
}

/** Applies operations in order, one transaction each, so one bad operation cannot block the queue. */
export async function push(pool: Pool, who: Identity, ops: ParsedOp[]) {
  const results: OpResult[] = [];
  for (const op of ops) {
    const result = await transaction(pool, (c) => applyOnce(c, who, op));
    // Stop here: later operations may depend on this one.
    if (result === 'photo_missing') return { results, missingPhotos: [(op as Extract<ParsedOp, { kind: 'add_photo' }>).photoId] };
    results.push(result);
  }
  return { results, missingPhotos: [] };
}

async function applyOnce(c: Client, who: Identity, op: ParsedOp): Promise<OpResult | 'photo_missing'> {
  const { opId, taskId, ...body } = op;
  // Taking the site lock first means two copies of one request cannot interleave.
  await c.query('SELECT 1 FROM sites WHERE id = $1 FOR UPDATE', [who.siteId]);

  const { rows: [seen] } = await c.query('SELECT * FROM applied_ops WHERE op_id = $1', [opId]);
  if (seen) {
    if (seen.user_id !== who.userId || seen.task_id !== taskId || !isDeepStrictEqual(seen.body, body)) {
      return { opId, outcome: 'rejected', reason: 'op_id_reused', task: null };
    }
    return { opId, outcome: seen.outcome, reason: seen.reason ?? undefined, task: await readTask(c, who, taskId) };
  }

  const task = await readTask(c, who, taskId);
  const decision = task ? await decide(c, who, task, op) : { outcome: 'rejected' as const, reason: 'task_not_found' };
  if (decision === 'photo_missing') return decision;

  await c.query('INSERT INTO applied_ops (op_id, user_id, task_id, body, outcome, reason) VALUES ($1, $2, $3, $4, $5, $6)',
    [opId, who.userId, taskId, body, decision.outcome, decision.reason ?? null]);
  return { opId, ...decision, task: task && await readTask(c, who, taskId) };
}

type Decision = { outcome: OpOutcome; reason?: string };

async function decide(c: Client, who: Identity, task: Task, op: ParsedOp): Promise<Decision | 'photo_missing'> {
  const touch = async (set: string, values: unknown[] = []) =>
    c.query(`UPDATE tasks SET seq = $2${set} WHERE id = $1`, [task.id, await nextSeq(c, who.siteId), ...values]);

  switch (op.kind) {
    case 'claim':
      if (task.assigneeId === who.userId) return { outcome: 'applied' };
      if (task.assigneeId) return { outcome: 'rejected', reason: 'already_claimed' };
      await touch(', assignee_id = $3', [who.userId]);
      return { outcome: 'applied' };

    case 'set_status':
      if (task.assigneeId !== who.userId) return { outcome: 'rejected', reason: 'not_assignee' };
      if (RANK[op.status] < RANK[task.status]) return { outcome: 'rejected', reason: 'status_went_backwards' };
      await touch(', status = $3', [op.status]);
      return { outcome: 'applied' };

    case 'edit_note': {
      const won = op.baseNoteVersion === task.noteVersion;
      await c.query('INSERT INTO note_revisions (task_id, op_id, author_id, text, won) VALUES ($1, $2, $3, $4, $5)',
        [task.id, op.opId, who.userId, op.text, won]);
      if (!won) return { outcome: 'conflict', reason: 'note_changed_by_someone_else' };
      await touch(', note = $3, note_version = note_version + 1', [op.text]);
      return { outcome: 'applied' };
    }

    case 'add_photo': {
      const { rows: [blob] } = await c.query('SELECT sha256 FROM photo_blobs WHERE id = $1 AND owner_id = $2', [op.photoId, who.userId]);
      if (!blob) return 'photo_missing';
      if (blob.sha256 !== op.sha256) return { outcome: 'rejected', reason: 'photo_checksum_mismatch' };
      await c.query('INSERT INTO task_photos (photo_id, task_id) VALUES ($1, $2)', [op.photoId, task.id]);
      await touch('');
      return { outcome: 'applied' };
    }
  }
}

async function readTask(c: Client, who: Identity, taskId: string): Promise<Task | null> {
  return (await c.query<Task>(`SELECT ${TASK_COLUMNS} ${TASK_FROM} WHERE t.id = $1 AND t.site_id = $2`, [taskId, who.siteId])).rows[0] ?? null;
}

export async function pull(pool: Pool, who: Identity, since: number, limit: number): Promise<PullPage> {
  const { rows } = await pool.query<Task>(
    `SELECT ${TASK_COLUMNS} ${TASK_FROM} WHERE t.site_id = $1 AND t.seq > $2 ORDER BY t.seq LIMIT $3`, [who.siteId, since, limit + 1]);
  const tasks = rows.slice(0, limit);
  return { tasks, cursor: tasks.at(-1)?.seq ?? since, hasMore: rows.length > limit };
}
