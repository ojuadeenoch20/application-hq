import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * AES-256-GCM encryption for OAuth tokens at rest, with key rotation.
 *
 * Current format:  `v2:<keyId>:<iv>:<authTag>:<ciphertext>` (base64url)
 * Legacy format:   `v1:<iv>:<authTag>:<ciphertext>` (still decryptable)
 *
 * Keyring (server env only, never NEXT_PUBLIC_):
 *   TOKEN_ENCRYPTION_KEY            current key (32 bytes, base64 or hex)
 *   TOKEN_ENCRYPTION_KEY_ID         id for the current key, e.g. "2026-01"
 *                                   (default "k1"; [A-Za-z0-9_-]{1,32})
 *   TOKEN_ENCRYPTION_KEY_PREVIOUS   previous key, kept only so old
 *   TOKEN_ENCRYPTION_KEY_PREVIOUS_ID  ciphertexts still decrypt
 *   TOKEN_ENCRYPTION_KEYS_OLD       optional JSON map {"old-id":"<key>"}
 *                                   for more than one retired key
 *
 * Rotation procedure: set PREVIOUS = old key/id, set KEY/ID = new key,
 * deploy, then re-encrypt stored tokens (reencryptToken, or simply let
 * the next sync/refresh rewrite them), finally remove PREVIOUS.
 * See docs/SECURITY.md. Never log plaintext or ciphertext.
 */

const IV_BYTES = 12;
const KEY_BYTES = 32;
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function parseEncryptionKey(raw: string): Buffer {
  const value = raw.trim();
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, "hex");
  } else {
    try {
      const decoded = Buffer.from(value, "base64");
      if (decoded.length === KEY_BYTES) key = decoded;
    } catch {
      key = null;
    }
  }
  if (!key || key.length !== KEY_BYTES) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must be a 32-byte key encoded as base64 or hex " +
        "(generate one with: openssl rand -base64 32).",
    );
  }
  return key;
}

export interface Keyring {
  currentId: string;
  keys: Map<string, Buffer>;
}

export function loadKeyring(
  env: Record<string, string | undefined> = process.env,
): Keyring {
  const currentRaw = env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!currentRaw) throw new Error("TOKEN_ENCRYPTION_KEY is not set.");
  const currentId = env.TOKEN_ENCRYPTION_KEY_ID?.trim() || "k1";
  if (!KEY_ID_RE.test(currentId)) {
    throw new Error("TOKEN_ENCRYPTION_KEY_ID has an invalid format.");
  }
  const keys = new Map<string, Buffer>();
  keys.set(currentId, parseEncryptionKey(currentRaw));

  const prevRaw = env.TOKEN_ENCRYPTION_KEY_PREVIOUS?.trim();
  if (prevRaw) {
    const prevId = env.TOKEN_ENCRYPTION_KEY_PREVIOUS_ID?.trim() || "previous";
    if (!KEY_ID_RE.test(prevId)) {
      throw new Error("TOKEN_ENCRYPTION_KEY_PREVIOUS_ID has an invalid format.");
    }
    if (!keys.has(prevId)) keys.set(prevId, parseEncryptionKey(prevRaw));
  }

  const oldJson = env.TOKEN_ENCRYPTION_KEYS_OLD?.trim();
  if (oldJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(oldJson);
    } catch {
      throw new Error("TOKEN_ENCRYPTION_KEYS_OLD must be a JSON object.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("TOKEN_ENCRYPTION_KEYS_OLD must be a JSON object.");
    }
    for (const [id, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (!KEY_ID_RE.test(id) || typeof raw !== "string") {
        throw new Error("TOKEN_ENCRYPTION_KEYS_OLD has an invalid entry.");
      }
      if (!keys.has(id)) keys.set(id, parseEncryptionKey(raw));
    }
  }
  return { currentId, keys };
}

function encryptWith(plaintext: string, key: Buffer): [string, string, string] {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ];
}

function decryptWith(parts: [string, string, string], key: Buffer): string {
  const [ivB64, tagB64, dataB64] = parts;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  // Throws if the ciphertext or tag was tampered with.
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * Encrypt a token. With an explicit `key` argument this emits the legacy
 * v1 format (kept for tests/back-compat); otherwise it uses the env
 * keyring's current key and emits v2 with the key id.
 */
export function encryptToken(
  plaintext: string,
  key?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (!plaintext) throw new Error("Refusing to encrypt an empty token.");
  if (key) {
    return ["v1", ...encryptWith(plaintext, parseEncryptionKey(key))].join(":");
  }
  const ring = loadKeyring(env);
  const current = ring.keys.get(ring.currentId);
  if (!current) throw new Error("Current encryption key is missing.");
  return ["v2", ring.currentId, ...encryptWith(plaintext, current)].join(":");
}

export function decryptToken(
  payload: string,
  key?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const parts = payload.split(":");
  if (parts[0] === "v1" && parts.length === 4) {
    const body = parts.slice(1) as [string, string, string];
    if (key) return decryptWith(body, parseEncryptionKey(key));
    // Legacy ciphertext: try every key in the ring (current first).
    const ring = loadKeyring(env);
    const ordered = [
      ring.keys.get(ring.currentId),
      ...[...ring.keys.entries()]
        .filter(([id]) => id !== ring.currentId)
        .map(([, k]) => k),
    ].filter((k): k is Buffer => Boolean(k));
    let lastError: unknown = null;
    for (const candidate of ordered) {
      try {
        return decryptWith(body, candidate);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Stored token could not be decrypted.");
  }
  if (parts[0] === "v2" && parts.length === 5) {
    const [, keyId, ...body] = parts;
    if (key) return decryptWith(body as [string, string, string], parseEncryptionKey(key));
    const ring = loadKeyring(env);
    const found = ring.keys.get(keyId);
    if (!found) {
      throw new Error(
        `Stored token uses unknown encryption key id "${keyId}". ` +
          "Keep retired keys in TOKEN_ENCRYPTION_KEY_PREVIOUS / " +
          "TOKEN_ENCRYPTION_KEYS_OLD until tokens are re-encrypted.",
      );
    }
    return decryptWith(body as [string, string, string], found);
  }
  throw new Error("Stored token has an unrecognised format.");
}

/** True if the ciphertext should be rewritten under the current key. */
export function needsReencryption(
  payload: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const parts = payload.split(":");
  if (parts[0] !== "v2") return true;
  try {
    return parts[1] !== loadKeyring(env).currentId;
  } catch {
    return false;
  }
}

/** Decrypt with whatever key it was written under, re-encrypt current. */
export function reencryptToken(
  payload: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return encryptToken(decryptToken(payload, undefined, env), undefined, env);
}

/** Constant-time string comparison (e.g. for OAuth `state` checks). */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
