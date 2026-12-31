import { describe, expect, it } from "vitest";
import {
  RESET_NEUTRAL_MESSAGE,
  isRecoveryLanding,
  recoveryLinkError,
  validateNewPassword,
} from "@/lib/auth/password-reset";

describe("password reset helpers", () => {
  it("neutral message never confirms whether an account exists", () => {
    expect(RESET_NEUTRAL_MESSAGE).toMatch(/^If an account exists/);
  });
  it("enforces the password policy on the new password", () => {
    expect(validateNewPassword("short1A", "short1A")).toMatch(/10/);
    expect(validateNewPassword("alllowercase1", "alllowercase1")).toMatch(/upper/);
    expect(validateNewPassword("GoodPassw0rd", "GoodPassw0rd")).toBeNull();
  });
  it("requires the confirmation to match", () => {
    expect(validateNewPassword("GoodPassw0rd", "GoodPassw0re")).toMatch(/don't match/);
  });
  it("detects recovery landings", () => {
    expect(isRecoveryLanding("?reset=1", "")).toBe(true);
    expect(isRecoveryLanding("", "#access_token=x&type=recovery")).toBe(true);
    expect(isRecoveryLanding("", "")).toBe(false);
    expect(isRecoveryLanding("?reset=0", "#type=signup")).toBe(false);
  });
  it("detects expired/invalid link errors", () => {
    expect(recoveryLinkError("", "#error=access_denied&error_code=otp_expired")).toBe(true);
    expect(recoveryLinkError("?error_code=otp_expired", "")).toBe(true);
    expect(recoveryLinkError("?reset=1", "")).toBe(false);
  });
});
