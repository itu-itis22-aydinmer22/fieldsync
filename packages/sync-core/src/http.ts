import type { SyncApi } from './engine';
import type { Actor } from './store';
import type { Op, OpResult, PullPage } from './types';

export interface Session { user: Actor; accessToken: string; refreshToken: string }
export interface SessionStore { load(): Promise<Session | null>; save(session: Session | null): Promise<void> }
export interface HttpRequest { method: string; path: string; headers: Record<string, string>; body?: string | Uint8Array }
export interface HttpResponse { status: number; json: unknown }
export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
/** The user must sign in again. Unsent work stays on the device. */
export class SignInRequired extends Error {}

export class ApiClient implements SyncApi {
  private refreshing: Promise<Session> | null = null;

  constructor(private readonly transport: Transport, private readonly sessions: SessionStore) {}

  async login(username: string, password: string): Promise<Session> {
    const res = await this.transport({ method: 'POST', path: '/auth/login', headers: JSON_TYPE, body: JSON.stringify({ username, password }) });
    if (res.status !== 200) throw new HttpError(res.status, res.status === 401 ? 'Wrong username or password' : 'Could not sign in');
    const session = res.json as Session;
    await this.sessions.save(session);
    return session;
  }

  async uploadPhoto(id: string, bytes: Uint8Array, sha256: string): Promise<void> {
    await this.call({ method: 'PUT', path: `/photos/${id}`, headers: { 'content-type': 'application/octet-stream', 'x-content-sha256': sha256 }, body: bytes });
  }

  push(ops: Op[]) {
    return this.call({ method: 'POST', path: '/sync/push', headers: JSON_TYPE, body: JSON.stringify({ ops }) }) as Promise<{ results: OpResult[]; missingPhotos: string[] }>;
  }

  pull(since: number) {
    return this.call({ method: 'GET', path: `/sync/pull?since=${since}`, headers: {} }) as Promise<PullPage>;
  }

  private async call(request: HttpRequest): Promise<unknown> {
    const session = await this.sessions.load();
    if (!session) throw new SignInRequired('Sign in to sync');
    let res = await this.send(request, session);
    if (res.status === 401) res = await this.send(request, await this.refresh(session));
    // Only a refused refresh ends the session. A second 401 here is retried on the next sync.
    if (res.status < 200 || res.status >= 300) throw new HttpError(res.status, `${request.method} ${request.path} failed (${res.status})`);
    return res.json;
  }

  private send(request: HttpRequest, session: Session) {
    return this.transport({ ...request, headers: { ...request.headers, authorization: `Bearer ${session.accessToken}` } });
  }

  private refresh(stale: Session): Promise<Session> {
    this.refreshing ??= (async () => {
      const current = await this.sessions.load();
      if (current && current.accessToken !== stale.accessToken) return current;
      const res = await this.transport({ method: 'POST', path: '/auth/refresh', headers: JSON_TYPE, body: JSON.stringify({ refreshToken: stale.refreshToken }) });
      if (res.status === 401) throw new SignInRequired('Session expired');
      if (res.status !== 200) throw new HttpError(res.status, 'Could not refresh session');
      const next = res.json as Session;
      await this.sessions.save(next);
      return next;
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
}

const JSON_TYPE = { 'content-type': 'application/json' };
