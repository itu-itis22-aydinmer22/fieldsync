import { buildApp } from './app';
import { createPool, migrate } from './db';
import { seedDemo } from './seed';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const pool = createPool(env('DATABASE_URL'));
await migrate(pool);
if (process.env.SEED_DEMO === 'true') await seedDemo(pool);
const app = await buildApp(pool, {
  auth: { secret: env('JWT_SECRET'), accessTtlSeconds: 15 * 60, refreshTtlDays: 30 },
  corsOrigin: process.env.CORS_ORIGIN,
});
console.log(`Listening on ${await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) })}`);
