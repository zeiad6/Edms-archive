import crypto from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { sessions, users, type Session, type User } from "@/db/schema";
import {
  SESSION_TTL_SECONDS,
  signSession,
  verifySession,
  type VerifiedSessionCookie,
} from "@/lib/session";

export interface AuthSessionContext {
  session: Session;
  user: User;
  actor: User;
}

export interface CreatedServerSession {
  id: string;
  expiresAt: string;
  cookieValue: string;
}

/** Create a new random, database-backed session and its signed cookie value. */
export async function createServerSession(
  userId: number,
  actorId = userId,
  now = new Date(),
): Promise<CreatedServerSession> {
  const id = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
  await db.insert(sessions).values({
    id,
    userId,
    actorId,
    createdAt: now.toISOString(),
    expiresAt,
    revokedAt: null,
  });
  return { id, expiresAt, cookieValue: signSession(id, expiresAt) };
}

/**
 * Resolve a verified cookie against current server state. Signature validity
 * alone is never sufficient: expiry, revocation, effective user and real actor
 * are checked on every call.
 */
export async function resolveServerSession(
  verified: VerifiedSessionCookie,
  now = Date.now(),
): Promise<AuthSessionContext | null> {
  const [session] = await db.select().from(sessions).where(eq(sessions.id, verified.sessionId)).limit(1);
  if (!session || session.revokedAt) return null;
  const databaseExpiry = Date.parse(session.expiresAt);
  const cookieExpiry = Date.parse(verified.expiresAt);
  if (
    !Number.isFinite(databaseExpiry) ||
    databaseExpiry <= now ||
    !Number.isFinite(cookieExpiry) ||
    databaseExpiry !== cookieExpiry
  ) {
    return null;
  }

  const [[user], [actor]] = await Promise.all([
    db.select().from(users).where(eq(users.id, session.userId)).limit(1),
    db.select().from(users).where(eq(users.id, session.actorId)).limit(1),
  ]);
  if (!user || !actor || user.active !== 1 || actor.active !== 1) return null;
  return { session, user, actor };
}

export async function resolveSessionCookie(raw: string): Promise<AuthSessionContext | null> {
  const verified = verifySession(raw);
  return verified ? resolveServerSession(verified) : null;
}

/** Switch only the effective identity; the real actor and session id remain. */
export async function setSessionEffectiveUser(sessionId: string, userId: number): Promise<void> {
  await db.update(sessions).set({ userId }).where(eq(sessions.id, sessionId));
}

export async function revokeSession(sessionId: string, revokedAt = new Date().toISOString()): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

export async function revokeSessionCookie(raw: string | undefined): Promise<void> {
  if (!raw) return;
  const verified = verifySession(raw);
  if (verified) await revokeSession(verified.sessionId);
}

type UpdateExecutor = Pick<typeof db, "update">;

/** Revoke every active session for a password reset/change or deactivation. */
export async function revokeAllUserSessions(
  userId: number,
  executor: UpdateExecutor = db,
  revokedAt = new Date().toISOString(),
): Promise<void> {
  await executor
    .update(sessions)
    .set({ revokedAt })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}
