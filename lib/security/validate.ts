/**
 * Strict request validation helpers for API routes.
 * No external schema dependency: small, explicit, and testable.
 */

export const MAX_JSON_BODY_BYTES = 16_384;

export class ValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Read and parse a JSON object body with a hard size cap.
 * Returns {} for an empty body when `allowEmpty` is set.
 * Throws ValidationError on oversized / malformed / non-object bodies.
 */
export async function readJsonBody(
  request: Request,
  opts: { allowEmpty?: boolean; maxBytes?: number } = {},
): Promise<Record<string, unknown>> {
  const maxBytes = opts.maxBytes ?? MAX_JSON_BODY_BYTES;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ValidationError("Request body too large.");
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw new ValidationError("Request body too large.");
  }
  if (!text.trim()) {
    if (opts.allowEmpty) return {};
    throw new ValidationError("JSON body required.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ValidationError("Body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError("Body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Reject unknown keys so clients can't smuggle unexpected fields. */
export function assertOnlyKeys(
  body: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw new ValidationError(`Unexpected field: ${key}.`);
    }
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function assertUuid(value: unknown, field: string): string {
  if (!isUuid(value)) throw new ValidationError(`${field} must be a UUID.`);
  return value;
}

/** Password policy enforced at signup (also configure in Supabase Auth). */
export function validatePassword(password: string): string | null {
  if (typeof password !== "string" || password.length < 10) {
    return "Password must be at least 10 characters.";
  }
  if (password.length > 128) return "Password must be at most 128 characters.";
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must include upper-case, lower-case and a number.";
  }
  return null;
}
