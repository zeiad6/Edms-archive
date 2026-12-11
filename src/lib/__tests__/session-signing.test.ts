// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE_OPTIONS, signSession, verifySession } from "@/lib/session";

const TEST_SECRET = "unit-test-secret-0123456789";
const SID = "s".repeat(43);
const OTHER_SID = "t".repeat(43);
const future = () => new Date(Date.now() + 60_000).toISOString();

function tamperSignature(token: string): string {
  const dot = token.lastIndexOf(".");
  const sig = token.slice(dot + 1);
  const replacement = sig[0] === "A" ? "B" : "A";
  return `${token.slice(0, dot + 1)}${replacement}${sig.slice(1)}`;
}

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", TEST_SECRET);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("signed server-session cookies", () => {
  it("round-trips the random session id and expiry without exposing a uid", () => {
    const expiry = future();
    const token = signSession(SID, expiry);
    expect(verifySession(token)).toEqual({ sessionId: SID, expiresAt: expiry });
    const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
    expect(payload).toEqual({ v: 1, sid: SID, exp: Date.parse(expiry) });
    expect(payload).not.toHaveProperty("uid");
    expect(payload).not.toHaveProperty("userId");
    expect(payload).not.toHaveProperty("actorId");
  });

  it("uses different signatures for different session ids and secrets", () => {
    expect(signSession(SID, future())).not.toBe(signSession(OTHER_SID, future()));
    const first = signSession(SID, future());
    vi.stubEnv("AUTH_SECRET", "another-secret-key-9876543210");
    expect(verifySession(first)).toBeNull();
    expect(signSession(SID, future())).not.toBe(first);
  });

  it("rejects a changed session id or expiry", () => {
    const expiry = future();
    const original = signSession(SID, expiry);
    const other = signSession(OTHER_SID, expiry);
    expect(verifySession(other.slice(0, other.lastIndexOf(".")) + original.slice(original.lastIndexOf(".")))).toBeNull();

    const later = new Date(Date.parse(expiry) + 1000).toISOString();
    const changedExpiry = signSession(SID, later);
    expect(verifySession(changedExpiry.slice(0, changedExpiry.lastIndexOf(".")) + original.slice(original.lastIndexOf(".")))).toBeNull();
  });

  it("rejects signature tampering, truncation and extension", () => {
    const token = signSession(SID, future());
    expect(verifySession(tamperSignature(token))).toBeNull();
    expect(verifySession(token.slice(0, -1))).toBeNull();
    expect(verifySession(`${token}A`)).toBeNull();
  });

  it("rejects expired cookies at the preliminary gate", () => {
    const expiry = new Date(Date.now() + 60_000).toISOString();
    const token = signSession(SID, expiry);
    expect(verifySession(token, Date.parse(expiry) - 1)).not.toBeNull();
    expect(verifySession(token, Date.parse(expiry))).toBeNull();
    expect(verifySession(token, Date.parse(expiry) + 1)).toBeNull();
  });

  it("rejects legacy UID cookies even when their suffix has a signature shape", () => {
    expect(verifySession(`1.${"A".repeat(43)}`)).toBeNull();
    expect(verifySession("7")).toBeNull();
    expect(() => signSession("1", future())).toThrow(/invalid server session id/);
  });

  it.each([
    "",
    "abc",
    ".signature",
    "1.",
    `1.${"A".repeat(42)}`,
    `1.${"A".repeat(44)}`,
    `1.${"A".repeat(42)}=`,
    "x".repeat(513),
  ])("rejects malformed token %j", (token) => {
    expect(verifySession(token)).toBeNull();
  });

  it("fails closed when AUTH_SECRET is missing outside tests", () => {
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("NODE_ENV", "development");
    expect(() => signSession(SID, future())).toThrow(/AUTH_SECRET is missing/);
  });

  it("allows the documented test-only fallback", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AUTH_SECRET", "");
    const expiry = future();
    expect(verifySession(signSession(SID, expiry))).toEqual({ sessionId: SID, expiresAt: expiry });
  });
});

describe("cookie transport security", () => {
  it("keeps Secure enabled for normal production HTTPS", () => {
    expect(SESSION_COOKIE_OPTIONS.httpOnly).toBe(true);
    expect(SESSION_COOKIE_OPTIONS.sameSite).toBe("strict");
  });

  it("disables Secure only for authenticated desktop loopback HTTP", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "production-secret-0123456789-0123456789-0123456789");
    vi.stubEnv("EDMS_LOOPBACK_TOKEN", "desktop-loopback-token");
    const desktop = await import("@/lib/session");
    expect(desktop.SESSION_COOKIE_OPTIONS.secure).toBe(false);

    vi.resetModules();
    vi.stubEnv("EDMS_LOOPBACK_TOKEN", "");
    const https = await import("@/lib/session");
    expect(https.SESSION_COOKIE_OPTIONS.secure).toBe(true);
  });
});
