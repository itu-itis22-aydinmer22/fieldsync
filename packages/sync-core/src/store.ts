import { Db, type SqlDriver } from './db';
import type { Issue, Op, OpBody, OpResult, PullPage, Task, TaskView } from './types';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS outbox (
    position INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id TEXT NOT NULL UNIQUE, task_id TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS photos (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL, uploaded INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS issues (
    op_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, outcome TEXT NOT NULL,
    reason TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export interface Actor { id: string; name: string }
export interface LocalPhoto { id: string; taskId: string; sha256: string; bytes: Uint8Array; uploaded: number }

/** What the user sees: confirmed state with their own unsent operations replayed on top. */
export function overlay(task: Task, ops: OpBody[], me: Actor): TaskView {
  const view: TaskView = { ...task, pending: ops.length };
  for (const op of ops) {
    if (op.kind === 'claim' && !view.assigneeId) {
      view.assigneeId = me.id;
      view.assigneeName = me.name;
    } else if (op.kind === 'set_status') {
      view.status = op.status;
    } else if (op.kind === 'edit_note') {
      view.note = op.text;
      view.noteVersion += 1;
    } else if (op.kind === 'add_photo') {
      view.photoCount += 1;
    }
  }
  return view;
}

export class LocalStore {
  private constructor(private readonly db: Db, readonly me: Actor, private readonly newId: () => string) {}

  static async open(driver: SqlDriver, me: Actor, newId: () => string): Promise<LocalStore> {
    await driver.exec(SCHEMA);
    return new LocalStore(new Db(driver), me, newId);
  }

  // ---- user actions: durable once the promise resolves ----

  claim(taskId: string) { return this.enqueue(taskId, () => ({ kind: 'claim' })); }

  setStatus(taskId: string, status: 'in_progress' | 'done') {
    return this.enqueue(taskId, () => ({ kind: 'set_status', status }));
  }

  editNote(taskId: string, text: string, baseNoteVersion?: number) {
    // The base is the version the user was looking at. Their own queued edits count,
    // so two offline edits in a row do not conflict with each other.
    return this.enqueue(taskId, (view) => ({
      kind: 'edit_note', text, baseNoteVersion: baseNoteVersion ?? view.noteVersion,
    }));
  }

  /** Photo bytes and the operation that refers to them are committed together. */
  addPhoto(taskId: string, bytes: Uint8Array, sha256: string) {
    const photoId = this.newId();
    return this.enqueue(taskId, () => ({ kind: 'add_photo', photoId, sha256 }), (t) =>
      t.run('INSERT INTO photos (id, task_id, sha256, bytes) VALUES (?, ?, ?, ?)', [photoId, taskId, sha256, bytes]));
  }

  private enqueue(
    taskId: string, build: (view: TaskView) => OpBody, also?: (t: SqlDriver) => Promise<void>,
  ): Promise<string> {
    const opId = this.newId();
    return this.db.tx(async (t) => {
      const [row] = await t.all<{ data: string }>('SELECT data FROM tasks WHERE id = ?', [taskId]);
      if (!row) throw new Error(`Unknown task ${taskId}`);
      const queued = await t.all<{ body: string }>('SELECT body FROM outbox WHERE task_id = ? ORDER BY position', [taskId]);
      const view = overlay(JSON.parse(row.data), queued.map((q) => JSON.parse(q.body)), this.me);
      if (also) await also(t);
      await t.run('INSERT INTO outbox (op_id, task_id, body) VALUES (?, ?, ?)', [opId, taskId, JSON.stringify(build(view))]);
      return opId;
    });
  }

  // ---- reads ----

  async tasks(): Promise<TaskView[]> {
    // One statement, so tasks and outbox come from the same snapshot.
    const rows = await this.db.all<{ id: string; data: string; body: string | null }>(
      `SELECT t.id, t.data, o.body FROM tasks t LEFT JOIN outbox o ON o.task_id = t.id ORDER BY t.id, o.position`);
    const grouped = new Map<string, { task: Task; ops: OpBody[] }>();
    for (const row of rows) {
      const entry = grouped.get(row.id) ?? { task: JSON.parse(row.data) as Task, ops: [] };
      if (row.body) entry.ops.push(JSON.parse(row.body));
      grouped.set(row.id, entry);
    }
    return [...grouped.values()].map(({ task, ops }) => overlay(task, ops, this.me));
  }

  async confirmedTasks(): Promise<Task[]> {
    return (await this.db.all<{ data: string }>('SELECT data FROM tasks ORDER BY id')).map((r) => JSON.parse(r.data));
  }

  async issues(): Promise<Issue[]> {
    const rows = await this.db.all<{ op_id: string; task_id: string; outcome: Issue['outcome']; reason: string; body: string }>(
      'SELECT * FROM issues ORDER BY rowid');
    return rows.map((r) => ({ opId: r.op_id, taskId: r.task_id, outcome: r.outcome, reason: r.reason, body: JSON.parse(r.body) }));
  }

  dismissIssue(opId: string) { return this.db.tx((t) => t.run('DELETE FROM issues WHERE op_id = ?', [opId])); }

  async pendingCount(): Promise<number> {
    return (await this.db.all<{ n: number }>('SELECT count(*) AS n FROM outbox'))[0]!.n;
  }

  // ---- used by the sync engine ----

  async nextOps(limit: number): Promise<Op[]> {
    const rows = await this.db.all<{ op_id: string; task_id: string; body: string }>(
      'SELECT op_id, task_id, body FROM outbox ORDER BY position LIMIT ?', [limit]);
    return rows.map((r) => ({ opId: r.op_id, taskId: r.task_id, ...(JSON.parse(r.body) as OpBody) }));
  }

  async photo(id: string): Promise<LocalPhoto | undefined> {
    return (await this.db.all<LocalPhoto>('SELECT id, task_id AS taskId, sha256, bytes, uploaded FROM photos WHERE id = ?', [id]))[0];
  }

  setPhotoUploaded(id: string, uploaded: boolean) {
    return this.db.tx((t) => t.run('UPDATE photos SET uploaded = ? WHERE id = ?', [uploaded ? 1 : 0, id]));
  }

  /** Removes the op, stores the new confirmed row and records any issue, all or nothing. */
  settle(result: OpResult): Promise<void> {
    return this.db.tx(async (t) => {
      const [queued] = await t.all<{ task_id: string; body: string }>('SELECT task_id, body FROM outbox WHERE op_id = ?', [result.opId]);
      if (!queued) return;
      if (result.outcome !== 'applied') {
        await t.run('INSERT OR IGNORE INTO issues (op_id, task_id, outcome, reason, body) VALUES (?, ?, ?, ?, ?)',
          [result.opId, queued.task_id, result.outcome, result.reason ?? 'unknown', queued.body]);
      }
      if (result.task) await putTask(t, result.task);
      await t.run('DELETE FROM outbox WHERE op_id = ?', [result.opId]);
    });
  }

  async cursor(): Promise<number> {
    const [row] = await this.db.all<{ value: string }>("SELECT value FROM meta WHERE key = 'cursor'");
    return row ? Number(row.value) : 0;
  }

  /** Rows and cursor move together: a crash can never skip a page. */
  applyPage(page: PullPage): Promise<void> {
    return this.db.tx(async (t) => {
      for (const task of page.tasks) await putTask(t, task);
      await t.run("INSERT INTO meta (key, value) VALUES ('cursor', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [String(page.cursor)]);
    });
  }
}

/** A late response must not overwrite a newer row. */
function putTask(t: SqlDriver, task: Task): Promise<void> {
  return t.run(
    `INSERT INTO tasks (id, seq, data) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, data = excluded.data WHERE excluded.seq > tasks.seq`,
    [task.id, task.seq, JSON.stringify(task)]);
}
