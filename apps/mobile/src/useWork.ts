import { LocalStore, SignInRequired, SyncEngine, type Actor, type Issue, type TaskView } from '@fieldsync/sync-core';
import * as Crypto from 'expo-crypto';
import * as Network from 'expo-network';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { api } from './api';
import { openEncrypted } from './platform';

export type SyncState = 'syncing' | 'synced' | 'offline' | 'sign_in';
const RETRY_MS = 15_000;

/** Opens the user's database and keeps it in sync while the app is in use. */
export function useWork(user: Actor) {
  const [tasks, setTasks] = useState<TaskView[] | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [state, setState] = useState<SyncState>('syncing');
  const [error, setError] = useState<string | null>(null);
  const current = useRef<{ store: LocalStore; engine: SyncEngine } | null>(null);

  const reload = useCallback(async () => {
    const store = current.current?.store;
    if (!store) return;
    const [nextTasks, nextIssues] = await Promise.all([store.tasks(), store.issues()]);
    setTasks(nextTasks);
    setIssues(nextIssues);
  }, []);

  const sync = useCallback(async () => {
    if (!current.current) return;
    setState((s) => (s === 'synced' ? s : 'syncing'));
    try {
      await current.current.engine.sync();
      setState('synced');
    } catch (e) {
      setState(e instanceof SignInRequired ? 'sign_in' : 'offline');
    }
    await reload();
  }, [reload]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const store = await LocalStore.open(await openEncrypted(user.id), user, Crypto.randomUUID);
        if (!active) return;
        current.current = { store, engine: new SyncEngine(store, api) };
        await reload(); // show saved work before touching the network
        await sync();
      } catch (e) {
        setError((e as Error).message);
      }
    })();
    const network = Network.addNetworkStateListener((s) => { if (s.isConnected) void sync(); else setState('offline'); });
    const app = AppState.addEventListener('change', (s) => { if (s === 'active') void sync(); });
    const timer = setInterval(() => void sync(), RETRY_MS);
    return () => { active = false; current.current = null; network.remove(); app.remove(); clearInterval(timer); };
  }, [user.id, reload, sync]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Saves locally, updates the screen, then syncs in the background. */
  const act = useCallback(async (change: (store: LocalStore) => Promise<unknown>) => {
    if (!current.current) return;
    try {
      await change(current.current.store);
      setError(null);
    } catch (e) {
      setError(`Not saved: ${(e as Error).message}`);
      return;
    }
    await reload();
    void sync();
  }, [reload, sync]);

  return { tasks, issues, state, error, act, sync };
}
