import type { Session, SessionStore, SqlDriver } from '@fieldsync/sync-core';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { openDatabaseAsync } from 'expo-sqlite';
import { toDriver } from './driver';

const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** Tokens live in the iOS Keychain / Android Keystore, never in the database. */
export const sessionStore: SessionStore = {
  async load() {
    const value = await SecureStore.getItemAsync('session', OPTIONS);
    return value ? (JSON.parse(value) as Session) : null;
  },
  save: (session) => session
    ? SecureStore.setItemAsync('session', JSON.stringify(session), OPTIONS)
    : SecureStore.deleteItemAsync('session', OPTIONS),
};

/** One encrypted database per user, so signing in as someone else never mixes their work. */
export async function openEncrypted(userId: string): Promise<SqlDriver> {
  const keyName = `db-key-${userId}`;
  let key = await SecureStore.getItemAsync(keyName, OPTIONS);
  if (!key) {
    key = Array.from(await Crypto.getRandomBytesAsync(32), (b) => b.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync(keyName, key, OPTIONS);
  }
  const db = await openDatabaseAsync(`fieldsync-${userId}.db`);
  await db.execAsync(`PRAGMA key = "x'${key}'"`); // must be the first statement
  const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
  // Plain SQLite ignores "PRAGMA key" silently. Refuse to store data unencrypted.
  if (!cipher?.cipher_version) throw new Error('This build has no SQLCipher. Use a development or release build, not Expo Go.');
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  return toDriver(db);
}
