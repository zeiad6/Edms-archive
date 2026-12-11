/**
 * Signed session-cookie contract shared by the Next proxy and server actions.
 *
 * The cookie contains `<base64url(JSON)>.<base64url(HMAC-SHA256)>`. The JSON
 * payload is `{ "v": 1, "sid": "<random session id>", "exp": <epoch-ms> }`.
 * It intentionally contains no user id: the effective user and real actor are
 * loaded from the server-side `sessions` table on every request. Legacy
 * `<uid>.<signature>` cookies fail JSON parsing and are therefore invalidated.
 */

import crypto from "node:crypto";
import "./env";

export const SESSION_COOKIE = "edms_uid" as const;
/** Internal proxy-overwritten marker; never trust a client-supplied copy. */
export const LOGIN_CONTEXT_HEADER = "x-edms-login-page" as const;
export const API_CONTEXT_HEADER = "x-edms-api-request" as const;
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const isProduction = process.env.NODE_ENV === "production";
const usesLoopbackHttp = !!process.env.EDMS_LOOPBACK_TOKEN?.trim();

export const SESSION_COOKIE_OPTIONS = {
  path: "/",
  httpOnly: true,
  sameSite: "strict" as const,
  // Electron's authenticated loopback server is plain HTTP. Setting Secure in
  // that mode makes the browser drop the cookie; normal production HTTPS keeps
  // the Secure attribute enabled.
  secure: isProduction && !usesLoopbackHttp,
  maxAge: SESSION_TTL_SECONDS,
};

export interface VerifiedSessionCookie {
  sessionId: string;
  expiresAt: string;
}

interface SessionCookiePayload {
  v: 1;
  sid: string;
  exp: number;
}

/** Fail-fast secret resolution. Only tests may use the local test secret. */
function getSecret(): string {
  const secret = process.env.AUTH_SECRET?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === "test") return "test-only-secret";
  throw new Error(
    "[session] AUTH_SECRET is missing — set a 32+ byte AUTH_SECRET env var before boot.",
  );
}

function signature(payload: string): string {
  return crypto.createHmac("sha256", getSecret()).update(payload).digest("base64url");
}

/** Sign a server-issued random session id and its database-backed expiry. */
export function signSession(sessionId: string, expiresAt: string): string {
  const expiresAtMs = Date.parse(expiresAt);
  if (!SESSION_ID_PATTERN.test(sessionId) || !Number.isFinite(expiresAtMs)) {
    throw new Error("[session] invalid server session id or expiry");
  }
  const payload: SessionCookiePayload = { v: 1, sid: sessionId, exp: expiresAtMs };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${signature(encoded)}`;
}

/**
 * Verify cookie structure, HMAC and expiry. Database revocation and active-user
 * checks are deliberately performed later by `session-store.ts`; a successful
 * result here is only a preliminary proxy gate.
 */
export function verifySession(token: string, now = Date.now()): VerifiedSessionCookie | null {
  if (!token || token.length > 512) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const encoded = token.slice(0, dot);
  const suppliedSignature = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(suppliedSignature)) return null;

  const expectedSignature = signature(encoded);
  const a = Buffer.from(suppliedSignature);
  const b = Buffer.from(expectedSignature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<SessionCookiePayload>;
    if (
      payload.v !== 1 ||
      typeof payload.sid !== "string" ||
      !SESSION_ID_PATTERN.test(payload.sid) ||
      typeof payload.exp !== "number" ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp <= now
    ) {
      return null;
    }
    return { sessionId: payload.sid, expiresAt: new Date(payload.exp).toISOString() };
  } catch {
    return null;
  }
}
