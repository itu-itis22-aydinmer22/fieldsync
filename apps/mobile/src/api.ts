import { ApiClient, type Transport } from '@fieldsync/sync-core';
import { fetch } from 'expo/fetch';
import { sessionStore } from './platform';

const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000';
const TIMEOUT_MS = 20_000;

const transport: Transport = async ({ method, path, headers, body }) => {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(BASE_URL + path, { method, headers, body: body as string | Uint8Array<ArrayBuffer> | undefined, signal: abort.signal });
    return { status: res.status, json: await res.json().catch(() => null) };
  } finally {
    clearTimeout(timer);
  }
};

export const api = new ApiClient(transport, sessionStore);
