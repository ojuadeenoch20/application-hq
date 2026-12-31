import { validatePassword } from "@/lib/security/validate";

/** Shown for every reset request, whether or not the email has an account,
 *  so the form cannot be used to probe which emails are registered. */
export const RESET_NEUTRAL_MESSAGE =
  "If an account exists for that email, a reset link is on its way. Check your inbox (and spam folder).";

export const RESET_EXPIRED_MESSAGE =
  "That reset link is invalid or has expired. Request a new one below.";

export function validateNewPassword(password: string, confirm: string): string | null {
  const policyError = validatePassword(password);
  if (policyError) return policyError;
  if (password !== confirm) return "Passwords don't match. Please re-enter them.";
  return null;
}

/** True when the current URL looks like a Supabase password-recovery landing:
 *  our own ?reset=1 marker, or Supabase's #...&type=recovery hash. */
export function isRecoveryLanding(search: string, hash: string): boolean {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (params.get("reset") === "1") return true;
  const hashParams = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  return hashParams.get("type") === "recovery";
}

/** Supabase puts error details in the hash for expired/invalid links. */
export function recoveryLinkError(search: string, hash: string): boolean {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const hashParams = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  return Boolean(
    params.get("error") || params.get("error_code") ||
    hashParams.get("error") || hashParams.get("error_code"),
  );
}
