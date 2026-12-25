/** Minimal SQLite surface, implemented by expo-sqlite on device and node:sqlite in tests. */
export type SqlValue = string | number | null | Uint8Array;

export interface SqlDriver {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlValue[]): Promise<void>;
  all<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
}

/**
 * Serialises access to one SQLite connection. Without this, a UI read that
 * lands between BEGIN and COMMIT would see (or join) a half-finished write.
 */
export class Db {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly driver: SqlDriver) {}

  tx<T>(fn: (t: SqlDriver) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      await this.driver.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this.driver);
        await this.driver.exec('COMMIT');
        return result;
      } catch (error) {
        await this.driver.exec('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  }

  all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.enqueue(() => this.driver.all<T>(sql, params));
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
