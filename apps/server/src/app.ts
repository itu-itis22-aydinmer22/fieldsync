import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Auth, type AuthConfig, type Identity } from './auth';
import type { Pool } from './db';
import { opSchema, pull, push } from './sync';

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

export interface AppOptions { auth: AuthConfig; pageSize?: number; loginsPerMinute?: number; corsOrigin?: string }

export async function buildApp(pool: Pool, options: AppOptions) {
  const app = Fastify({ bodyLimit: 1024 * 1024 });
  const auth = new Auth(pool, options.auth);
  await app.register(rateLimit, { global: false });
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_PHOTO_BYTES }, (_req, body, done) => done(null, body));

  if (options.corsOrigin) {
    // Only for the browser demo; the mobile app does not need CORS.
    app.addHook('onRequest', async (req, reply) => {
      reply.header('access-control-allow-origin', options.corsOrigin)
        .header('access-control-allow-headers', 'authorization, content-type, x-content-sha256')
        .header('access-control-allow-methods', 'GET, POST, PUT');
      if (req.method === 'OPTIONS') return reply.code(204).send();
    });
    app.options('/*', async (_req, reply) => reply.code(204).send());
  }

  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_request' });
    const status = error.statusCode ?? 500;
    if (status >= 500) console.error(error);
    return reply.code(status).send({ error: status >= 500 ? 'internal_error' : error.message });
  });

  const identify = async (req: FastifyRequest): Promise<Identity> => {
    const who = await auth.verify(req.headers.authorization?.replace(/^Bearer /, '') ?? '');
    if (!who) throw Object.assign(new Error('unauthorized'), { statusCode: 401 });
    return who;
  };

  app.get('/health', async () => ({ ok: true }));

  app.post('/auth/login', { config: { rateLimit: { max: options.loginsPerMinute ?? 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { username, password } = z.object({ username: z.string().max(100), password: z.string().max(200) }).parse(req.body);
    return (await auth.login(username, password)) ?? reply.code(401).send({ error: 'invalid_credentials' });
  });

  app.post('/auth/refresh', async (req, reply) => {
    const { refreshToken } = z.object({ refreshToken: z.string().max(200) }).parse(req.body);
    return (await auth.refresh(refreshToken)) ?? reply.code(401).send({ error: 'invalid_refresh_token' });
  });

  app.get('/sync/pull', async (req) => {
    const who = await identify(req);
    const { since } = z.object({ since: z.coerce.number().int().min(0) }).parse(req.query);
    return pull(pool, who, since, options.pageSize ?? 100);
  });

  app.post('/sync/push', async (req) => {
    const who = await identify(req);
    const { ops } = z.object({ ops: z.array(opSchema).min(1).max(50) }).parse(req.body);
    return push(pool, who, ops);
  });

  app.put('/photos/:id', async (req, reply) => {
    const who = await identify(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const bytes = req.body as Buffer;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== req.headers['x-content-sha256']) return reply.code(422).send({ error: 'checksum_mismatch' });
    await pool.query('INSERT INTO photo_blobs (id, owner_id, sha256, bytes) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING', [id, who.userId, sha256, bytes]);
    const { rows: [stored] } = await pool.query('SELECT owner_id, sha256 FROM photo_blobs WHERE id = $1', [id]);
    if (stored.owner_id !== who.userId || stored.sha256 !== sha256) return reply.code(409).send({ error: 'photo_id_taken' });
    return { ok: true };
  });

  return app;
}
