/**
 * Remembered-username storage. Passwords are deliberately unsupported.
 *
 * Desktop uses Electron safeStorage (DPAPI / Keychain / libsecret) for a fixed
 * username record. That protects data at rest, but it is not a boundary against
 * same-origin renderer JavaScript: such script can invoke any exposed bridge.
 * The desktop bridge therefore has no arbitrary key/decrypt operation and the
 * main process removes legacy password ciphertext without decrypting it.
 *
 * The plain-browser fallback keeps only a username in an AES-GCM envelope. Its
 * origin-derived key is obfuscation, not protection from script running in the
 * same origin. No password is accepted, migrated or returned in either tier.
 */

const NS = "edms:remember";
const USERNAME_KEY = "username";
const LEGACY_PASSWORD_KEY = "password";
const KDF_ITERATIONS = 150_000;
const MAX_USERNAME_UTF8_BYTES = 320;
const MAX_BROWSER_ENVELOPE_LENGTH = 8192;

export interface SecureBridge {
  setUsername(value: string): Promise<boolean>;
  getUsername(): Promise<string | null>;
  deleteUsername(): Promise<boolean>;
}

interface ElectronWindow {
  edmsSecure?: SecureBridge;
}

function bridge(): SecureBridge | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as ElectronWindow).edmsSecure ?? null;
}

/** True when the fixed OS-keychain-backed username bridge is present. */
export function hasSecureStore(): boolean {
  return bridge() !== null;
}

function validUsername(value: string): boolean {
  return (
    value.length > 0 &&
    new TextEncoder().encode(value).byteLength <= MAX_USERNAME_UTF8_BYTES &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function removeBrowserRecord(key: string): boolean {
  if (typeof window === "undefined") return true;
  try {
    localStorage.removeItem(`${NS}:${key}`);
    return localStorage.getItem(`${NS}:${key}`) === null;
  } catch {
    return false;
  }
}

// ── Browser fallback: PBKDF2 → AES-GCM, username only ──────────────────────

interface Envelope {
  v: 1;
  salt: string;
  iv: string;
  ct: string;
}

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`edms-origin-v1:${location.origin}`),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: KDF_ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function aesSetUsername(value: string): Promise<boolean> {
  if (!validUsername(value)) return false;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveKey(salt);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    aesKey,
    new TextEncoder().encode(value)
  );
  const env: Envelope = { v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  const serialized = JSON.stringify(env);
  if (serialized.length > MAX_BROWSER_ENVELOPE_LENGTH) return false;
  try {
    localStorage.setItem(`${NS}:${USERNAME_KEY}`, serialized);
    return localStorage.getItem(`${NS}:${USERNAME_KEY}`) === serialized;
  } catch {
    return false; // private mode / quota — caller treats it as not remembered
  }
}

async function aesGetUsername(): Promise<string | null> {
  let raw: string | null;
  try {
    raw = localStorage.getItem(`${NS}:${USERNAME_KEY}`);
  } catch {
    return null;
  }
  if (!raw) return null;
  if (raw.length > MAX_BROWSER_ENVELOPE_LENGTH) {
    removeBrowserRecord(USERNAME_KEY);
    return null;
  }
  try {
    const env = JSON.parse(raw) as Envelope;
    if (
      env.v !== 1 ||
      typeof env.salt !== "string" ||
      typeof env.iv !== "string" ||
      typeof env.ct !== "string"
    ) {
      throw new Error("invalid username envelope");
    }
    const aesKey = await deriveKey(unb64(env.salt));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(env.iv) as BufferSource },
      aesKey,
      unb64(env.ct) as BufferSource
    );
    const value = new TextDecoder().decode(plain);
    if (!validUsername(value)) throw new Error("invalid remembered username");
    return value;
  } catch {
    removeBrowserRecord(USERNAME_KEY);
    return null;
  }
}

// ── Public API ─────────────────────────────────────────────────────────────

/** Store a username. Legacy password writes are rejected and removed locally. */
export async function storeSecret(key: string, value: string): Promise<boolean> {
  if (key === LEGACY_PASSWORD_KEY) {
    removeBrowserRecord(LEGACY_PASSWORD_KEY);
    return false;
  }
  if (key !== USERNAME_KEY || !validUsername(value)) return false;
  const b = bridge();
  return b ? b.setUsername(value) : aesSetUsername(value);
}

/** Read only a username; a legacy password request always removes and returns null. */
export async function readSecret(key: string): Promise<string | null> {
  if (key === LEGACY_PASSWORD_KEY) {
    removeBrowserRecord(LEGACY_PASSWORD_KEY);
    return null;
  }
  if (key !== USERNAME_KEY) return null;
  const b = bridge();
  return b ? b.getUsername() : aesGetUsername();
}

/** Returns false when canonical/browser deletion could not be verified. */
export async function clearSecret(key: string): Promise<boolean> {
  if (key !== USERNAME_KEY && key !== LEGACY_PASSWORD_KEY) return false;
  const browserDeleted = removeBrowserRecord(key);
  if (key === LEGACY_PASSWORD_KEY) return browserDeleted;
  const b = bridge();
  if (!b) return browserDeleted;
  const desktopDeleted = await b.deleteUsername();
  return desktopDeleted && browserDeleted;
}

export const REMEMBER_KEYS = {
  username: USERNAME_KEY,
  /** @deprecated Password persistence is rejected; retained only for source migration. */
  password: LEGACY_PASSWORD_KEY,
} as const;

/** Human-readable description of the username-only storage tier. */
export function storageTierLabel(arabic: (s: string) => string): string {
  return hasSecureStore()
    ? arabic("حفظ اسم المستخدم فقط مشفّراً بمخزن مفاتيح النظام")
    : arabic("حفظ اسم المستخدم فقط مشفّراً محلياً على هذا الجهاز");
}
