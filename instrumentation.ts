/**
 * Runs once when the Next.js server starts. Fails closed if production
 * secrets are missing, placeholder or weak (see lib/security/config-guard).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertProductionConfig } = await import(
      "@/lib/security/config-guard"
    );
    assertProductionConfig();
  }
}
