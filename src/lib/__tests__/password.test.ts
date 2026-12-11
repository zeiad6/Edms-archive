// @vitest-environment node
// Server-side test: touches node:crypto / node:fs / @/db. Under the
// default jsdom environment Vite externalizes those builtins and the file
// fails to collect with `No such built-in module: node:`.
import { describe, it, expect } from "vitest";
import { generateOneTimePassword, hashPassword, sanitizePastedPassword, verifyPassword } from "@/lib/password";

describe("hashPassword", () => {
  it("returns a self-describing scrypt hash with 6 parts", () => {
    const hash = hashPassword("Secret@123");
    const parts = hash.split("$");
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe("scrypt");
    expect(Number(parts[1])).toBeGreaterThanOrEqual(2); // N
    expect(Number(parts[2])).toBeGreaterThanOrEqual(1); // r
    expect(Number(parts[3])).toBeGreaterThanOrEqual(1); // p
    expect(parts[4]).toMatch(/^[0-9a-f]+$/); // salt hex
    expect(parts[5]).toMatch(/^[0-9a-f]+$/); // hash hex
  });

  it("produces a different hash per call (fresh salt)", () => {
    expect(hashPassword("Secret@123")).not.toBe(hashPassword("Secret@123"));
  });
});

describe("verifyPassword", () => {
  it("accepts the correct password", () => {
    const hash = hashPassword("Secret@123");
    expect(verifyPassword("Secret@123", hash)).toBe(true);
  });

  it("rejects a wrong password", () => {
    const hash = hashPassword("Secret@123");
    expect(verifyPassword("Wrong@123", hash)).toBe(false);
  });

  it("rejects null / undefined stored hashes (legacy users)", () => {
    expect(verifyPassword("Secret@123", null)).toBe(false);
    expect(verifyPassword("Secret@123", undefined)).toBe(false);
  });

  it("rejects malformed hashes", () => {
    expect(verifyPassword("Secret@123", "not-a-hash")).toBe(false);
    expect(verifyPassword("Secret@123", "scrypt$1$2$3$aa$bb")).toBe(false); // N < 2
    expect(verifyPassword("Secret@123", "bcrypt$32768$8$1$aa$bb")).toBe(false); // unknown scheme
  });

  it("rejects hashes with empty salt or hash", () => {
    expect(verifyPassword("Secret@123", "scrypt$32768$8$1$$bb")).toBe(false);
    expect(verifyPassword("Secret@123", "scrypt$32768$8$1$aa$")).toBe(false);
  });

  it("generates independent high-entropy one-time bootstrap passwords", () => {
    const passwords = Array.from({ length: 16 }, () => generateOneTimePassword());
    expect(new Set(passwords).size).toBe(passwords.length);
    for (const password of passwords) {
      expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(verifyPassword(password, hashPassword(password))).toBe(true);
    }
  });
});

describe("sanitizePastedPassword", () => {
  it("strips surrounding whitespace copied from the page", () => {
    expect(sanitizePastedPassword("  Password@123\n")).toBe("Password@123");
    expect(sanitizePastedPassword("\tPassword@123 ")).toBe("Password@123");
  });

  it("strips RTL copy artifacts (LRM/RLM, zero-width, bidi isolates)", () => {
    expect(sanitizePastedPassword("\u200EPassword@123\u200F")).toBe("Password@123");
    expect(sanitizePastedPassword("\u200BPassword@123\u2066")).toBe("Password@123");
  });

  it("keeps inner content untouched", () => {
    expect(sanitizePastedPassword("Password@123")).toBe("Password@123");
    expect(sanitizePastedPassword("a b")).toBe("a b");
    expect(sanitizePastedPassword("")).toBe("");
  });

  it("makes a dirty paste verify against a clean hash (login contract)", () => {
    const hash = hashPassword("Password@123");
    expect(verifyPassword(sanitizePastedPassword(" Password@123\u200E"), hash)).toBe(true);
  });
});