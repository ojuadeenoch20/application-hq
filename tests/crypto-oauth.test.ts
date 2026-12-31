import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getGmailConfig } from "@/lib/gmail/config";
import {
  decryptToken,
  encryptToken,
  parseEncryptionKey,
  safeEqual,
} from "@/lib/gmail/crypto";
import {
  buildRecruitingQuery,
  toEmailMetadata,
} from "@/lib/gmail/gmail-api";
import {
  buildAuthorizationUrl,
  exchangeCodeForTokens,
  GMAIL_READONLY_SCOPE,
  refreshAccessToken,
  revokeToken,
} from "@/lib/gmail/oauth";

const KEY = randomBytes(32).toString("base64");
const ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  GOOGLE_REDIRECT_URI: "https://app.example/api/gmail/callback",
  TOKEN_ENCRYPTION_KEY: KEY,
};

describe("token encryption (AES-256-GCM)", () => {
  it("round-trips and never stores plaintext", () => {
    const ciphertext = encryptToken("ya29.secret-token", KEY);
    expect(ciphertext).not.toContain("secret-token");
    expect(ciphertext.startsWith("v1:")).toBe(true);
    expect(decryptToken(ciphertext, KEY)).toBe("ya29.secret-token");
  });

  it("uses a fresh IV per encryption", () => {
    expect(encryptToken("same", KEY)).not.toBe(encryptToken("same", KEY));
  });

  it("rejects tampered ciphertext and wrong keys", () => {
    const ciphertext = encryptToken("token", KEY);
    const tampered = ciphertext.slice(0, -2) + "AA";
    expect(() => decryptToken(tampered, KEY)).toThrow();
    expect(() =>
      decryptToken(ciphertext, randomBytes(32).toString("base64")),
    ).toThrow();
  });

  it("accepts hex keys and rejects wrong-length keys", () => {
    expect(parseEncryptionKey("a".repeat(64))).toHaveLength(32);
    expect(() => parseEncryptionKey("too-short")).toThrow(/32-byte/);
  });

  it("safeEqual compares in constant time semantics", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("config / demo mode", () => {
  it("reports missing vars by name only and enables demo mode", () => {
    const config = getGmailConfig({});
    expect(config.configured).toBe(false);
    expect(config.demoMode).toBe(true);
    expect(config.missing).toContain("GOOGLE_CLIENT_ID");
    expect(getGmailConfig(ENV).configured).toBe(true);
  });
});

describe("OAuth", () => {
  it("builds an authorization URL with readonly scope + offline access", () => {
    const url = new URL(buildAuthorizationUrl({ state: "state-123", env: ENV }));
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(url.searchParams.get("scope")).toBe(GMAIL_READONLY_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("redirect_uri")).toBe(ENV.GOOGLE_REDIRECT_URI);
  });

  it("exchanges a code and refreshes via injected fetch", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(
        JSON.stringify({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 3600,
          scope: GMAIL_READONLY_SCOPE,
          token_type: "Bearer",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const tokens = await exchangeCodeForTokens({
      code: "auth-code",
      fetchFn,
      env: ENV,
    });
    expect(tokens.accessToken).toBe("access-1");
    expect(tokens.refreshToken).toBe("refresh-1");
    expect(calls[0].body).toContain("grant_type=authorization_code");

    const refreshed = await refreshAccessToken({
      refreshToken: "refresh-1",
      fetchFn,
      env: ENV,
    });
    expect(refreshed.accessToken).toBe("access-1");
    expect(calls[1].body).toContain("grant_type=refresh_token");
  });

  it("revoke is best-effort and reports failure instead of throwing", async () => {
    const okFetch = (async () =>
      new Response("", { status: 200 })) as typeof fetch;
    const badFetch = (async () => {
      throw new Error("network");
    }) as typeof fetch;
    expect(await revokeToken({ token: "t", fetchFn: okFetch })).toBe(true);
    expect(await revokeToken({ token: "t", fetchFn: badFetch })).toBe(false);
  });
});

describe("Gmail API metadata mapping", () => {
  it("maps headers/snippet/internalDate and carries no body", () => {
    const metadata = toEmailMetadata({
      id: "abc",
      threadId: "t1",
      labelIds: ["INBOX"],
      snippet: "Thank you for applying",
      internalDate: "1766217600000",
      payload: {
        headers: [
          { name: "From", value: "Acme <careers@acme.example>" },
          { name: "Subject", value: "Application received" },
          { name: "Date", value: "Sat, 20 Dec 2026 09:00:00 +0000" },
        ],
      },
    });
    expect(metadata.gmailMessageId).toBe("abc");
    expect(metadata.subject).toBe("Application received");
    expect(metadata.receivedAt).toBe(new Date(1766217600000).toISOString());
    expect(metadata).not.toHaveProperty("body");
  });

  it("search query narrows to recruiting mail and excludes promotions", () => {
    const query = buildRecruitingQuery(90);
    expect(query).toContain("newer_than:90d");
    expect(query).toContain("-category:promotions");
    expect(query).toContain("interview");
  });
});
