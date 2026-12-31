import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteAccount } from "@/lib/account/delete-account";
import {
  decryptToken,
  encryptToken,
  needsReencryption,
  reencryptToken,
} from "@/lib/gmail/crypto";
import { productionConfigProblems } from "@/lib/security/config-guard";
import { checkRateLimit, resetRateLimits } from "@/lib/security/rate-limit";
import {
  assertOnlyKeys,
  assertUuid,
  readJsonBody,
  validatePassword,
  ValidationError,
} from "@/lib/security/validate";
import { buildCsp } from "@/middleware";

const key = () => randomBytes(32).toString("base64");

describe("rate limiting", () => {
  beforeEach(() => resetRateLimits());
  it("allows up to the limit then blocks with retry-after", () => {
    const now = 1_000_000;
    expect(checkRateLimit("k", 3, 60_000, now).allowed).toBe(true);
    expect(checkRateLimit("k", 3, 60_000, now).allowed).toBe(true);
    expect(checkRateLimit("k", 3, 60_000, now).allowed).toBe(true);
    const blocked = checkRateLimit("k", 3, 60_000, now);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });
  it("resets after the window and isolates keys", () => {
    const now = 1_000_000;
    checkRateLimit("a", 1, 1000, now);
    expect(checkRateLimit("a", 1, 1000, now).allowed).toBe(false);
    expect(checkRateLimit("b", 1, 1000, now).allowed).toBe(true);
    expect(checkRateLimit("a", 1, 1000, now + 1001).allowed).toBe(true);
  });
});

describe("request validation", () => {
  it("rejects oversized, malformed and non-object bodies", async () => {
    const big = new Request("http://x.test", {
      method: "POST",
      body: JSON.stringify({ a: "x".repeat(20_000) }),
    });
    await expect(readJsonBody(big)).rejects.toBeInstanceOf(ValidationError);
    const bad = new Request("http://x.test", { method: "POST", body: "{" });
    await expect(readJsonBody(bad)).rejects.toBeInstanceOf(ValidationError);
    const arr = new Request("http://x.test", { method: "POST", body: "[]" });
    await expect(readJsonBody(arr)).rejects.toBeInstanceOf(ValidationError);
  });
  it("rejects unknown keys and bad UUIDs", () => {
    expect(() => assertOnlyKeys({ a: 1, evil: 2 }, ["a"])).toThrow();
    expect(() => assertUuid("not-a-uuid", "id")).toThrow();
    expect(
      assertUuid("123e4567-e89b-42d3-a456-426614174000", "id"),
    ).toContain("123e4567");
  });
  it("password policy", () => {
    expect(validatePassword("short1A")).toMatch(/10/);
    expect(validatePassword("alllowercase1")).toMatch(/upper/);
    expect(validatePassword("GoodPassw0rd")).toBeNull();
  });
});

describe("token key rotation", () => {
  it("encrypts v2 with key id, decrypts after rotation via previous key", () => {
    const oldKey = key();
    const newKey = key();
    const before = { TOKEN_ENCRYPTION_KEY: oldKey, TOKEN_ENCRYPTION_KEY_ID: "2025-01" };
    const ciphertext = encryptToken("refresh-token", undefined, before);
    expect(ciphertext.startsWith("v2:2025-01:")).toBe(true);

    const after = {
      TOKEN_ENCRYPTION_KEY: newKey,
      TOKEN_ENCRYPTION_KEY_ID: "2026-01",
      TOKEN_ENCRYPTION_KEY_PREVIOUS: oldKey,
      TOKEN_ENCRYPTION_KEY_PREVIOUS_ID: "2025-01",
    };
    expect(decryptToken(ciphertext, undefined, after)).toBe("refresh-token");
    expect(needsReencryption(ciphertext, after)).toBe(true);
    const rotated = reencryptToken(ciphertext, after);
    expect(rotated.startsWith("v2:2026-01:")).toBe(true);
    // New ciphertext decrypts with only the new key present.
    expect(
      decryptToken(rotated, undefined, {
        TOKEN_ENCRYPTION_KEY: newKey,
        TOKEN_ENCRYPTION_KEY_ID: "2026-01",
      }),
    ).toBe("refresh-token");
    // Old ciphertext without the old key must fail, not silently pass.
    expect(() =>
      decryptToken(ciphertext, undefined, {
        TOKEN_ENCRYPTION_KEY: newKey,
        TOKEN_ENCRYPTION_KEY_ID: "2026-01",
      }),
    ).toThrow(/unknown encryption key id/);
  });
  it("still decrypts legacy v1 ciphertexts through the keyring", () => {
    const k = key();
    const legacy = encryptToken("tok", k);
    expect(legacy.startsWith("v1:")).toBe(true);
    expect(
      decryptToken(legacy, undefined, { TOKEN_ENCRYPTION_KEY: k }),
    ).toBe("tok");
  });
});

describe("production config guard", () => {
  it("allows demo-only and non-production", () => {
    expect(productionConfigProblems({ NODE_ENV: "production" })).toEqual([]);
    expect(
      productionConfigProblems({ NODE_ENV: "development", GOOGLE_CLIENT_ID: "x" }),
    ).toEqual([]);
  });
  it("fails closed on placeholders and partial config", () => {
    const problems = productionConfigProblems({
      NODE_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://YOUR_PROJECT.supabase.co",
      GOOGLE_CLIENT_ID: "abc",
    });
    expect(problems.join(" ")).toMatch(/placeholder/);
    expect(problems.join(" ")).toMatch(/partially configured/);
    expect(problems.join(" ")).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
  });
  it("rejects weak encryption keys and non-https redirect", () => {
    const problems = productionConfigProblems({
      NODE_ENV: "production",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret-value",
      GOOGLE_REDIRECT_URI: "http://app.example/api/gmail/callback",
      TOKEN_ENCRYPTION_KEY: "too-short",
    });
    expect(problems.join(" ")).toMatch(/https/);
    expect(problems.join(" ")).toMatch(/32-byte/);
  });
});

describe("CSP", () => {
  it("uses nonce + strict-dynamic, no unsafe-inline scripts", () => {
    const csp = buildCsp("abc123", true);
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });
});

describe("account deletion", () => {
  function mockDb() {
    const calls: string[] = [];
    const db = {
      from(table: string) {
        return {
          delete() {
            return {
              eq() {
                return {
                  select: async () => {
                    calls.push(`delete:${table}`);
                    return { data: [{ id: "1" }], error: null };
                  },
                };
              },
            };
          },
          update() {
            return {
              eq: async () => {
                calls.push(`anonymise:${table}`);
                return { error: null };
              },
            };
          },
          insert: async () => {
            calls.push(`insert:${table}`);
            return { error: null };
          },
        };
      },
    };
    return { db: db as never, calls };
  }

  it("revokes, deletes in order, anonymises, deletes auth user", async () => {
    const { db, calls } = mockDb();
    const revokeGmail = vi.fn(async () => true);
    const deleteAuthUser = vi.fn(async () => {
      calls.push("auth:deleteUser");
    });
    const result = await deleteAccount({
      db,
      userId: "123e4567-e89b-42d3-a456-426614174000",
      revokeGmail,
      deleteAuthUser,
    });
    expect(result.revokedAtGoogle).toBe(true);
    expect(revokeGmail).toHaveBeenCalledOnce();
    expect(deleteAuthUser).toHaveBeenCalledOnce();
    expect(calls.indexOf("delete:gmail_connections")).toBeLessThan(
      calls.indexOf("auth:deleteUser"),
    );
    expect(calls).toContain("anonymise:security_events");
    expect(calls[calls.length - 1]).toBe("insert:security_events");
  });

  it("continues deletion even if Google revocation fails", async () => {
    const { db } = mockDb();
    const result = await deleteAccount({
      db,
      userId: "123e4567-e89b-42d3-a456-426614174000",
      revokeGmail: async () => {
        throw new Error("network");
      },
      deleteAuthUser: async () => undefined,
    });
    expect(result.revokedAtGoogle).toBe(false);
    expect(result.deleted.applications).toBe(1);
  });
});
