import type { SqlDriver, SqlValue } from '@fieldsync/sync-core';
import { DatabaseSync } from 'node:sqlite';

/** Same SQL as on the device, against a real SQLite file. */
export class NodeSqlite implements SqlDriver {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL');
  }
  async exec(sql: string) { this.db.exec(sql); }
  async run(sql: string, params: SqlValue[] = []) { this.db.prepare(sql).run(...params); }
  async all<T>(sql: string, params: SqlValue[] = []) { return this.db.prepare(sql).all(...params) as T[]; }
  close() { this.db.close(); }
}
