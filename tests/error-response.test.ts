import { describe, expect, it, vi } from "vitest";
import {
  errorCodeFor,
  errorResponse,
  sanitizeErrorMessage,
} from "@/lib/gmail/http";

describe("sanitizeErrorMessage", () => {
  it("keeps diagnosable DB detail", () => {
    expect(
      sanitizeErrorMessage(
        "Failed to load applications: permission denied for table applications",
      ),
    ).toContain("permission denied for table applications");
  });

  it("strips emails, bearer tokens, supabase keys and JWTs", () => {
    const out = sanitizeErrorMessage(
      "user ojuadeenoch@gmail.com Bearer ya29.secret-token-value sb_secret_abc123XYZ " +
        "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.signaturepart",
    );
    expect(out).not.toContain("ojuadeenoch@gmail.com");
    expect(out).not.toContain("ya29");
    expect(out).not.toContain("sb_secret_");
    expect(out).not.toContain("eyJ");
  });

  it("caps length", () => {
    expect(sanitizeErrorMessage("x ".repeat(500)).length).toBeLessThanOrEqual(300);
  });
});

describe("errorCodeFor", () => {
  it("classifies known failures", () => {
    expect(
      errorCodeFor(new Error("Failed to load applications: permission denied for table applications")),
    ).toBe("db_permission");
    expect(errorCodeFor(new Error("Gmail API request failed (403)."))).toBe("gmail_api_403");
    expect(errorCodeFor(new Error('relation "public.email_events" does not exist'))).toBe("db_schema");
    expect(errorCodeFor(new Error("violates check constraint"))).toBe("db_constraint");
    expect(errorCodeFor(new Error("Stored token could not be decrypted."))).toBe("token_decrypt");
    expect(errorCodeFor(new Error("boom"))).toBe("internal");
  });
});

describe("errorResponse", () => {
  it("returns generic error + safe code and logs sanitised detail", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = errorResponse(
      "sync",
      new Error("Failed to load applications: permission denied for table applications"),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("db_permission");
    expect(body.error).not.toContain("applications");
    expect(spy.mock.calls[0][0]).toContain("[api:sync]");
    expect(spy.mock.calls[0][0]).toContain("code=db_permission");
    expect(spy.mock.calls[0][0]).toContain("permission denied");
    spy.mockRestore();
  });
});
