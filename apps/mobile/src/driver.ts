import type { SqlDriver } from '@fieldsync/sync-core';
import type { SQLiteDatabase } from 'expo-sqlite';

export const toDriver = (db: SQLiteDatabase): SqlDriver => ({
  exec: (sql) => db.execAsync(sql),
  run: async (sql, params = []) => { await db.runAsync(sql, params); },
  all: (sql, params = []) => db.getAllAsync(sql, params),
});
