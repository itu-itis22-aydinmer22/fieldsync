import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { jwtVerify, SignJWT } from 'jose';
import { transaction, type Client, type Pool } from './db';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export interface Identity { userId: string; siteId: string }
export interface AuthConfig { secret: string; accessTtlSeconds: number; refreshTtlDays: number }
interface UserRow { id: string; site_id: string; name: string; password_hash: string }

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 32)).toString('hex')}`;
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt = '', hash = ''] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 32);
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

export class Auth {
  private readonly key: Uint8Array;
  private readonly dummyHash = hashPassword(randomUUID());

  constructor(private readonly pool: Pool, private readonly config: AuthConfig) {
    if (config.secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
    this.key = new TextEncoder().encode(config.secret);
  }

  async login(username: string, password: string) {
    const { rows: [user] } = await this.pool.query<UserRow>('SELECT * FROM users WHERE username = $1', [username]);
    // Do the same work for unknown users, so timing does not reveal who exists.
    const ok = await passwordMatches(password, user?.password_hash ?? await this.dummyHash);
    if (!user || !ok) return null;
    return transaction(this.pool, async (c) => (await this.issue(c, user, randomUUID(), null)).session);
  }

  /**
   * Rotates the refresh token. On mobile the response is often lost, leaving the
   * device with the old token, so an old token is accepted again until one of its
   * replacements has been used. The first replacement used wins and cancels its
   * siblings; anyone presenting a cancelled or superseded token after that holds
   * a copied chain, and the whole family is revoked.
   */
  async refresh(token: string) {
    return transaction(this.pool, async (c) => {
      const { rows: [found] } = await c.query<{ family: string }>('SELECT family FROM refresh_tokens WHERE hash = $1', [sha256(token)]);
      if (!found) return null;
      // Lock the family in a fixed order, so concurrent refreshes queue up.
      const { rows: family } = await c.query<{ hash: string; user_id: string; parent_hash: string | null; revoked: boolean; expired: boolean; used: boolean; just_used: boolean }>(
        `SELECT *, expires_at < now() AS expired, used_at IS NOT NULL AS used,
           coalesce(used_at > now() - interval '1 minute', false) AS just_used
         FROM refresh_tokens WHERE family = $1 ORDER BY hash FOR UPDATE`, [found.family]);
      const row = family.find((r) => r.hash === sha256(token))!;
      if (row.expired) return null;
      const usedChild = family.find((r) => r.parent_hash === row.hash && r.used);
      if (row.revoked || usedChild) {
        // A delayed copy of an old request gets nothing, but is not treated as theft.
        if (!row.revoked && usedChild?.just_used) return null;
        await c.query('UPDATE refresh_tokens SET revoked = true WHERE family = $1', [found.family]);
        return null;
      }
      await c.query('UPDATE refresh_tokens SET used_at = coalesce(used_at, now()) WHERE hash = $1', [row.hash]);
      if (row.parent_hash) await c.query('UPDATE refresh_tokens SET revoked = true WHERE parent_hash = $1 AND hash <> $2', [row.parent_hash, row.hash]);
      const { rows: [user] } = await c.query<UserRow>('SELECT * FROM users WHERE id = $1', [row.user_id]);
      return (await this.issue(c, user!, found.family, row.hash)).session;
    });
  }

  async verify(token: string): Promise<Identity | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'], issuer: 'fieldsync' });
      return { userId: payload.sub!, siteId: payload.site as string };
    } catch {
      return null;
    }
  }

  private async issue(c: Client, user: UserRow, family: string, parent: string | null) {
    const refreshToken = randomBytes(32).toString('base64url');
    const hash = sha256(refreshToken);
    await c.query(`INSERT INTO refresh_tokens (hash, user_id, family, parent_hash, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
      [hash, user.id, family, parent, this.config.refreshTtlDays]);
    const accessToken = await new SignJWT({ site: user.site_id })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(user.id).setIssuer('fieldsync').setJti(randomUUID())
      .setExpirationTime(Math.floor(Date.now() / 1000) + this.config.accessTtlSeconds).sign(this.key);
    return { session: { user: { id: user.id, name: user.name }, accessToken, refreshToken } };
  }
}
