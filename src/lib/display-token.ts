import 'server-only';

import crypto from 'crypto';
import net from 'net';
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { displayTokens } from '@/db/schema';

/**
 * Revocable read-only display tokens (AbleSign signage etc).
 *
 * - 256-bit random token, base64url (43 chars). Only the SHA-256 hash is stored.
 * - A token grants exactly one scope. It is never a session and never reaches
 *   NextAuth, server actions or any other route.
 * - Validation fails closed and never logs the token.
 */

export const DISPLAY_SCOPE_WORKSHOP = 'workshop_wip';
export const DISPLAY_WORKSHOP_PATH = '/display/workshop';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;

export function generateDisplayToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashDisplayToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function isWellFormedToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

/** Exact IPv4/IPv6 addresses only, comma/whitespace separated. Returns null when empty. */
export function parseAllowedIps(input: string | null | undefined): string[] | null {
  const list = (input ?? '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  if (list.length === 0) return null;
  for (const ip of list) {
    if (!net.isIP(ip)) throw new Error(`Invalid IP address: ${ip.slice(0, 64)}`);
  }
  return [...new Set(list.map(normalizeIp))];
}

function normalizeIp(ip: string): string {
  const v = ip.trim().toLowerCase();
  return v.startsWith('::ffff:') && net.isIPv4(v.slice(7)) ? v.slice(7) : v;
}

/**
 * Client IP as appended by the trusted reverse proxy: the LAST X-Forwarded-For entry
 * (earlier entries are client-controlled), falling back to X-Real-IP.
 * Verified on `next start`: Next does NOT add its own entry when the header is present, so this is
 * only meaningful behind exactly one trusted proxy that appends/overwrites X-Forwarded-For.
 * With extra hops (CDN + proxy) the last entry is the nearest hop, not the client.
 */
export function clientIpFromHeaders(h: { get(name: string): string | null }): string | null {
  const xff = h.get('x-forwarded-for');
  const candidate = (xff ? xff.split(',').pop() : h.get('x-real-ip'))?.trim();
  return candidate && net.isIP(candidate) ? normalizeIp(candidate) : null;
}

export type DisplayTokenResult = { ok: true; id: number } | { ok: false };

/**
 * { ok: true } only for a live, in-scope token that satisfies the optional IP allowlist.
 * { ok: false } for any genuinely bad token (malformed, unknown, revoked, expired, wrong scope, IP).
 *
 * THROWS (generic message, no token material) when the token store cannot be read. Callers
 * must not treat that as "invalid": the display route lets it reach its error boundary, which
 * shows nothing and retries, so a transient database fault does not permanently blank a screen.
 *
 * No in-app rate limiting: tokens are 256-bit (online guessing is infeasible) and the client IP is
 * only as trustworthy as the proxy chain, so a limiter keyed on it could be abused to lock out every
 * screen. Apply request rate limits at the reverse proxy instead (see docs/display-tokens.md).
 */
export async function validateDisplayToken(
  token: unknown,
  scope: string,
  clientIp: string | null,
): Promise<DisplayTokenResult> {
  if (!isWellFormedToken(token)) return { ok: false };

  let row;
  try {
    row = await db.query.displayTokens.findFirst({
      where: eq(displayTokens.tokenHash, hashDisplayToken(token)),
    });
  } catch {
    console.error('[display-token] token store unavailable');
    throw new Error('Display token store unavailable');
  }

  if (!row) return { ok: false };

  const now = new Date();
  if (row.revokedAt || row.scope !== scope || (row.expiresAt && row.expiresAt <= now)) return { ok: false };

  // Stored allowlist that cannot be parsed fails closed.
  let allowed: string[] | null;
  try {
    allowed = parseAllowedIps(row.allowedIps);
  } catch {
    return { ok: false };
  }
  if (allowed && (!clientIp || !allowed.includes(clientIp))) return { ok: false };

  // Throttled usage stamp: avoids a DB write on every 30s refresh. Failure is non-fatal.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) {
    db.update(displayTokens)
      .set({ lastUsedAt: now })
      .where(and(eq(displayTokens.id, row.id), or(isNull(displayTokens.lastUsedAt), lt(displayTokens.lastUsedAt, new Date(now.getTime() - LAST_USED_THROTTLE_MS)))))
      .catch(() => undefined);
  }

  return { ok: true, id: row.id };
}

export async function createDisplayTokenRecord(input: {
  name: string;
  createdBy: number | null;
  allowedIps?: string | null;
  expiresAt?: Date | null;
}) {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 100) throw new Error('Name must be 1-100 characters.');
  const ips = parseAllowedIps(input.allowedIps);
  const token = generateDisplayToken();
  const [row] = await db.insert(displayTokens).values({
    name,
    tokenHash: hashDisplayToken(token),
    scope: DISPLAY_SCOPE_WORKSHOP,
    allowedIps: ips ? ips.join(',') : null,
    createdBy: input.createdBy,
    expiresAt: input.expiresAt ?? null,
  }).returning({ id: displayTokens.id });
  return { id: row.id, token };
}

export async function listDisplayTokenRecords() {
  // Never select token_hash: it is not needed by any consumer.
  return db.select({
    id: displayTokens.id,
    name: displayTokens.name,
    scope: displayTokens.scope,
    allowedIps: displayTokens.allowedIps,
    createdAt: displayTokens.createdAt,
    expiresAt: displayTokens.expiresAt,
    revokedAt: displayTokens.revokedAt,
    lastUsedAt: displayTokens.lastUsedAt,
  }).from(displayTokens).orderBy(desc(displayTokens.createdAt));
}

export async function revokeDisplayTokenRecord(id: number) {
  await db.update(displayTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(displayTokens.id, id), isNull(displayTokens.revokedAt)));
}
