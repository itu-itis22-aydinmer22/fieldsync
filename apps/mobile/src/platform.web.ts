import type { Session, SessionStore, SqlDriver } from '@fieldsync/sync-core';
import { openDatabaseAsync } from 'expo-sqlite';
import { toDriver } from './driver';

// Browser demo only: browsers have no secure store and this SQLite build has no encryption.
export const sessionStore: SessionStore = {
  load: async () => JSON.parse(localStorage.getItem('session') ?? 'null') as Session | null,
  save: async (session) => localStorage.setItem('session', JSON.stringify(session)),
};

export async function openEncrypted(userId: string): Promise<SqlDriver> {
  return toDriver(await openDatabaseAsync(`fieldsync-${userId}.db`));
}
