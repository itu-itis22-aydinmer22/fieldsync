import { ApiClient, HttpError, LocalStore, SyncEngine, type HttpRequest, type HttpResponse, type Op, type Session, type SqlDriver, type SqlValue, type Task } from '@fieldsync/sync-core';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import type { Pool } from '../src/db';
import { NodeSqlite } from './sqlite';
import { createSite, grantSession, sha256, tempDir, type App, type TestUser } from './world';

/** Seeded generator. The seed fixes every decision; real I/O timing can still vary slightly. */
function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: T[]) => items[Math.floor(next() * items.length)]!,
  };
}
type Rng = ReturnType<typeof rng>;

export const emptyStats = () => ({
  operations: 0, requestsLost: 0, responsesLost: 0, duplicates: 0, lateDeliveries: 0,
  expiredTokens: 0, crashes: 0, conflicts: 0, rejections: 0, photos: 0,
});
export type Stats = ReturnType<typeof emptyStats>;

class Crash extends Error {}
class Offline extends Error {}

/** Kills the app before or after a chosen SQL statement, including BEGIN and COMMIT. */
class CrashingDriver implements SqlDriver {
  private countdown = Infinity;
  private dead = false;
  constructor(private readonly inner: NodeSqlite, private readonly random: Rng) {}
  arm(statements: number) { this.countdown = statements; }
  get crashed() { return this.dead; }
  exec(sql: string) { return this.step(() => this.inner.exec(sql)); }
  run(sql: string, params?: SqlValue[]) { return this.step(() => this.inner.run(sql, params)); }
  all<T>(sql: string, params?: SqlValue[]) { return this.step(() => this.inner.all<T>(sql, params)); }
  private async step<T>(work: () => Promise<T>): Promise<T> {
    if (this.dead) throw new Crash();
    if (--this.countdown > 0) return work();
    this.dead = true;
    if (this.random.chance(0.5)) await work();
    throw new Crash();
  }
}

class Device {
  store!: LocalStore;
  engine!: SyncEngine;
  driver!: CrashingDriver;
  private file!: NodeSqlite;
  /** Operations whose promise resolved: the user was told "saved". */
  readonly saved = new Map<string, { taskId: string; note?: string; photo?: string }>();
  /** Every id ever generated, saved or not. */
  readonly attempted = new Set<string>();

  constructor(private readonly path: string, readonly user: TestUser, private session: Session | null,
    private readonly world: World) {}

  async boot() {
    this.file = new NodeSqlite(this.path);
    this.driver = new CrashingDriver(this.file, this.world.random);
    const newId = () => { const id = randomUUID(); this.attempted.add(id); return id; };
    this.store = await LocalStore.open(this.driver, { id: this.user.id, name: this.user.name }, newId);
    const driver = this.driver;
    const api = new ApiClient(async (request) => {
      const response = await this.world.transport(request);
      if (driver.crashed) throw new Crash();
      return response;
    }, {
      load: async () => this.session,
      save: async (session) => { if (driver.crashed) throw new Crash(); this.session = session; },
    });
    this.engine = new SyncEngine(this.store, api);
  }

  /** Closing without COMMIT rolls back, exactly like the OS ending the process. */
  async restart() {
    this.driver.arm(0);
    await this.driver.exec('SELECT 1').catch(() => undefined);
    this.file.close();
    this.world.stats.crashes++;
    await this.boot();
  }

  close() { this.file.close(); }
}

class World {
  healthy = false;
  readonly inFlight = new Set<Promise<unknown>>();
  constructor(private readonly app: App, readonly random: Rng, readonly stats: Stats) {}

  transport = async (request: HttpRequest): Promise<HttpResponse> => {
    if (this.healthy) return this.deliver(request);
    const { random, stats } = this;
    await sleep(random.int(3));
    if (random.chance(0.12)) { stats.requestsLost++; throw new Offline(); }
    if (request.headers.authorization && random.chance(0.05)) {
      stats.expiredTokens++;
      return this.deliver({ ...request, headers: { ...request.headers, authorization: 'Bearer expired' } });
    }
    if (random.chance(0.08)) {
      // The client gives up; the server receives the request later, out of order.
      stats.lateDeliveries++;
      const delay = random.int(25);
      void this.track(sleep(delay).then(() => this.deliver(request)));
      throw new Offline();
    }
    if (random.chance(0.12)) { stats.responsesLost++; await this.deliver(request); throw new Offline(); }
    if (random.chance(0.12)) {
      stats.duplicates++;
      if (request.path !== '/auth/refresh' && random.chance(0.5)) return (await Promise.all([this.deliver(request), this.deliver(request)]))[0];
      await this.deliver(request);
    }
    return this.deliver(request);
  };

  private deliver(request: HttpRequest): Promise<HttpResponse> {
    return this.track(this.app.inject({
      method: request.method as 'GET', url: request.path, headers: request.headers,
      payload: request.body instanceof Uint8Array ? Buffer.from(request.body) : request.body,
    }).then((res) => {
      if (res.statusCode >= 500) throw new Error(`Server error: ${res.body}`);
      return { status: res.statusCode, json: res.json() as unknown };
    }));
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.inFlight.add(work);
    work.catch(() => undefined).finally(() => this.inFlight.delete(work));
    return work;
  }

  async settle() { while (this.inFlight.size) await Promise.all(this.inFlight); }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Only injected faults are expected. Any other error is a bug and fails the scenario. */
const tolerate = (error: unknown) => {
  const expiredTwice = error instanceof HttpError && error.status === 401;
  if (!(error instanceof Crash || error instanceof Offline || expiredTwice)) throw error;
};

export async function runScenario(app: App, pool: Pool, seed: number, stats: Stats): Promise<void> {
  const random = rng(seed);
  const world = new World(app, random, stats);
  const temp = tempDir();
  const site = await createSite(pool, 2, 3);
  // Two people, one of them signed in on two phones.
  const owners = [site.users[0]!, site.users[1]!, site.users[0]!];
  const devices = await Promise.all(owners.map(async (user, i) =>
    new Device(join(temp.dir, `${i}.db`), user, await grantSession(pool, user), world)));
  try {
    world.healthy = true;
    for (const device of devices) { await device.boot(); await device.engine.sync(); }
    world.healthy = false;

    const act = async (device: Device) => {
      const taskId = random.pick(site.taskIds);
      const { store } = device;
      const record: { taskId: string; note?: string; photo?: string } = { taskId };
      let work: Promise<string>;
      switch (random.int(5)) {
        case 0: work = store.claim(taskId); break;
        case 1: work = store.setStatus(taskId, random.pick(['in_progress', 'done'])); break;
        case 2: case 3: record.note = `note ${randomUUID()}`; work = store.editNote(taskId, record.note); break;
        default: {
          const bytes = new Uint8Array(200 + random.int(2000)).map(() => random.int(256));
          record.photo = sha256(bytes);
          work = store.addPhoto(taskId, bytes, record.photo);
        }
      }
      device.saved.set(await work, record);
      stats.operations++;
    };

    for (let step = 0; step < 14; step++) {
      // Devices act, sync and die at the same time.
      const outcomes = await Promise.allSettled(devices.map(async (device) => {
        if (random.chance(0.25)) device.driver.arm(1 + random.int(40));
        const jobs: Promise<unknown>[] = [];
        if (random.chance(0.6)) jobs.push(device.engine.sync().catch(tolerate));
        for (let i = random.int(3); i > 0; i--) jobs.push(act(device).catch(tolerate));
        await Promise.all(jobs);
        if (device.driver.crashed) await device.restart();
        else device.driver.arm(Infinity);
      }));
      for (const o of outcomes) if (o.status === 'rejected') throw o.reason;
    }

    // The network comes back. Two rounds: the first sends, the second sees everyone's changes.
    await world.settle();
    world.healthy = true;
    for (let round = 0; round < 2; round++) for (const device of devices) await device.engine.sync();
    await check(pool, site.siteId, devices, stats);
  } catch (error) {
    throw new Error(`Scenario ${seed} failed: ${(error as Error).message}`, { cause: error });
  } finally {
    await world.settle().catch(() => undefined);
    for (const device of devices) device.close();
    temp.remove();
  }
}

function must(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }

async function check(pool: Pool, siteId: string, devices: Device[], stats: Stats) {
  const query = async <T>(sql: string) => (await pool.query(sql, [siteId])).rows as T[];
  const applied = await query<{ op_id: string; user_id: string; task_id: string; outcome: string; body: Op }>(
    'SELECT o.* FROM applied_ops o JOIN users u ON u.id = o.user_id WHERE u.site_id = $1');
  const notes = await query<{ op_id: string; task_id: string; text: string; won: boolean; id: number }>(
    'SELECT n.* FROM note_revisions n JOIN tasks t ON t.id = n.task_id WHERE t.site_id = $1 ORDER BY n.id');
  const photos = await query<{ photo_id: string; task_id: string; sha256: string; bytes: Buffer }>(
    'SELECT p.photo_id, p.task_id, b.sha256, b.bytes FROM task_photos p JOIN photo_blobs b ON b.id = p.photo_id JOIN tasks t ON t.id = p.task_id WHERE t.site_id = $1');
  const server = await query<Omit<Task, 'assigneeName'>>(
    `SELECT id, title, location, priority, status, assignee_id AS "assigneeId", note, note_version AS "noteVersion", seq,
      (SELECT count(*) FROM task_photos p WHERE p.task_id = tasks.id) AS "photoCount" FROM tasks WHERE site_id = $1 ORDER BY id`);
  const byId = new Map(applied.map((o) => [o.op_id, o]));
  const attempted = new Set(devices.flatMap((d) => [...d.attempted]));

  // 1. Nothing the user saved is lost, nothing is applied twice, nothing is invented.
  for (const op of applied) must(attempted.has(op.op_id), `Server has an unknown operation ${op.op_id}`);
  for (const device of devices) {
    must(await device.store.pendingCount() === 0, 'Outbox did not drain');
    for (const [opId, record] of device.saved) {
      const op = byId.get(opId);
      must(op, `LOST: saved operation ${opId} never reached the server`);
      must(op.task_id === record.taskId && op.user_id === device.user.id, 'Operation landed on the wrong task or user');
      if (record.note !== undefined) must(notes.filter((n) => n.op_id === opId && n.text === record.note).length === 1, 'Note text missing or duplicated');
      if (record.photo !== undefined) {
        must(op.outcome === 'applied', `Photo was ${op.outcome}`);
        const stored = photos.filter((p) => p.sha256 === record.photo);
        must(stored.length === 1 && sha256(stored[0]!.bytes) === record.photo, 'Photo missing, duplicated or corrupted');
        stats.photos++;
      }
    }
    // 2. Every operation that did not simply apply is shown to its author.
    const shown = new Map((await device.store.issues()).map((i) => [i.opId, i.outcome]));
    const expected = applied.filter((o) => device.attempted.has(o.op_id) && o.outcome !== 'applied');
    must(shown.size === expected.length && expected.every((o) => shown.get(o.op_id) === o.outcome), 'A conflict or rejection was hidden from the user');

    // 3. Every phone ends up identical to the server.
    const local = (await device.store.confirmedTasks()).map(({ assigneeName: _name, ...task }) => task);
    must(isDeepStrictEqual(local.map(sorted), server.map(sorted)), 'Device and server differ after sync');
  }
  // 4. Each edit operation has exactly one revision, and the visible note is the last winner.
  const edits = applied.filter((o) => o.body.kind === 'edit_note');
  must(notes.length === edits.length && new Set(notes.map((n) => n.op_id)).size === edits.length, 'Note revisions duplicated or missing');
  for (const task of server) {
    const winners = notes.filter((n) => n.task_id === task.id && n.won);
    // A win is only legal if the author had seen the previous version. Otherwise someone was overwritten.
    winners.forEach((n, i) => must((byId.get(n.op_id)!.body as { baseNoteVersion?: number }).baseNoteVersion === i, 'A note was silently overwritten'));
    must(task.noteVersion === winners.length && task.note === (winners.at(-1)?.text ?? ''), 'Visible note is not the last accepted edit');
  }
  must(photos.length === applied.filter((o) => o.body.kind === 'add_photo' && o.outcome === 'applied').length, 'Photo attached more than once');
  stats.conflicts += applied.filter((o) => o.outcome === 'conflict').length;
  stats.rejections += applied.filter((o) => o.outcome === 'rejected').length;
}

const sorted = (value: object) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
