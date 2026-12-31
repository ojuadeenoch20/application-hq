#!/usr/bin/env node
/**
 * RLS isolation test for Oppfolio.
 *
 * Proves, against a REAL Supabase project with supabase/schema.sql applied,
 * that Row Level Security actually isolates users:
 *   - user B cannot select / update / delete user A's application
 *   - user B cannot insert rows owned by user A
 *   - user B cannot read user A's email_events, suggested_updates,
 *     application_activity, or user_settings
 *   - neither A nor B (nor an unauthenticated client) can read
 *     gmail_connections at all (encrypted tokens live there)
 *
 * Setup (test/staging project ONLY — never production, never real users):
 * see docs/SECURITY.md section 4 for exact steps, including creating the
 * two test users and seeding rows for user A so the cross-user checks are
 * non-vacuous.
 *
 * Required environment variables:
 *   SUPABASE_URL            e.g. https://YOUR_TEST_PROJECT.supabase.co
 *   SUPABASE_ANON_KEY       anon/publishable key of the TEST project
 *   TEST_USER_A_EMAIL / TEST_USER_A_PASSWORD
 *   TEST_USER_B_EMAIL / TEST_USER_B_PASSWORD
 *
 * Usage:
 *   node scripts/rls-isolation-test.mjs
 *
 * Prints PASS/FAIL per check, cleans up the application it creates, and
 * exits non-zero if any check fails. Never prints passwords or tokens.
 */

import { createClient } from "@supabase/supabase-js";

const REQUIRED_ENV = [
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "TEST_USER_A_EMAIL",
  "TEST_USER_A_PASSWORD",
  "TEST_USER_B_EMAIL",
  "TEST_USER_B_PASSWORD",
];

const missing = REQUIRED_ENV.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(
    `Missing required environment variable(s): ${missing.join(", ")}\n` +
      "See docs/SECURITY.md section 4 for setup. Refusing to run.",
  );
  process.exit(2);
}

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

function makeClient() {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
  }
}

/** True when a PostgREST result contains no rows (error or empty array). */
function noRows(result) {
  return Boolean(result.error) || !result.data || result.data.length === 0;
}

async function signIn(email, password, label) {
  const client = makeClient();
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (error || !data?.user) {
    // Do not print the email or password; the label is enough to debug.
    throw new Error(
      `Sign-in failed for ${label}: ${error?.message ?? "no user returned"}. ` +
        "Check the test user exists, is confirmed, and the password is correct.",
    );
  }
  return { client, userId: data.user.id };
}

async function main() {
  const a = await signIn(
    process.env.TEST_USER_A_EMAIL,
    process.env.TEST_USER_A_PASSWORD,
    "TEST_USER_A",
  );
  const b = await signIn(
    process.env.TEST_USER_B_EMAIL,
    process.env.TEST_USER_B_PASSWORD,
    "TEST_USER_B",
  );
  check("both test users can sign in", a.userId !== b.userId,
    a.userId === b.userId ? "A and B are the same user!" : "");

  let applicationId = null;
  const marker = `RLS isolation test ${new Date().toISOString()}`;

  try {
    // --- Positive control: A creates and can read its own application. ---
    const inserted = await a.client
      .from("applications")
      .insert({
        user_id: a.userId,
        title: marker,
        organization: "RLS Test Org",
        category: "Job",
        status: "Interested",
      })
      .select("id, title")
      .single();
    applicationId = inserted.data?.id ?? null;
    check("A can create an application", !inserted.error && Boolean(applicationId),
      inserted.error ? inserted.error.message : "");

    if (!applicationId) {
      throw new Error("Cannot continue without A's application row.");
    }

    const aReads = await a.client
      .from("applications")
      .select("id, title")
      .eq("id", applicationId);
    check("A can read its own application (positive control)",
      !aReads.error && aReads.data?.length === 1);

    // --- B must not see, modify, or delete A's application. ---
    const bSelect = await b.client
      .from("applications")
      .select("id, title")
      .eq("id", applicationId);
    check("B cannot select A's application", noRows(bSelect) && !bSelect.error,
      bSelect.error ? `unexpected error: ${bSelect.error.message}` : "");

    const bSelectByOwner = await b.client
      .from("applications")
      .select("id")
      .eq("user_id", a.userId);
    check("B cannot list applications owned by A",
      noRows(bSelectByOwner) && !bSelectByOwner.error);

    const bUpdate = await b.client
      .from("applications")
      .update({ title: "pwned by B" })
      .eq("id", applicationId)
      .select("id");
    check("B cannot update A's application (0 rows affected)",
      noRows(bUpdate) && !bUpdate.error,
      bUpdate.error ? `unexpected error: ${bUpdate.error.message}` : "");

    const bDelete = await b.client
      .from("applications")
      .delete()
      .eq("id", applicationId)
      .select("id");
    check("B cannot delete A's application (0 rows affected)",
      noRows(bDelete) && !bDelete.error,
      bDelete.error ? `unexpected error: ${bDelete.error.message}` : "");

    const aStillReads = await a.client
      .from("applications")
      .select("id, title")
      .eq("id", applicationId)
      .single();
    check("A's application is unchanged after B's update/delete attempts",
      !aStillReads.error && aStillReads.data?.title === marker);

    // --- B must not forge rows owned by A. ---
    const bForge = await b.client.from("applications").insert({
      user_id: a.userId,
      title: "forged by B",
      organization: "RLS Test Org",
      category: "Job",
    });
    check("B cannot insert an application owned by A", Boolean(bForge.error),
      bForge.error ? "" : "insert unexpectedly succeeded");
    if (!bForge.error) {
      // Best-effort cleanup of the forged row so a broken schema does not
      // leave junk behind; A owns it, so A can delete it.
      await a.client
        .from("applications")
        .delete()
        .eq("user_id", a.userId)
        .eq("title", "forged by B");
    }

    // --- A's Gmail-derived tables must be invisible to B. ---
    // A can create its own user_settings row; the other tables are
    // server-written, so they need the seed SQL in docs/SECURITY.md §4.
    // If A has no rows in a table, the B-check is vacuous and says so.
    const aSettings = await a.client
      .from("user_settings")
      .upsert({ user_id: a.userId }, { onConflict: "user_id" })
      .select("user_id");
    check("A can create/read its own user_settings (positive control)",
      !aSettings.error && aSettings.data?.length === 1,
      aSettings.error ? aSettings.error.message : "");

    for (const table of [
      "email_events",
      "suggested_updates",
      "suggested_applications",
      "application_activity",
      "user_settings",
    ]) {
      const aRows = await a.client
        .from(table)
        .select("user_id")
        .eq("user_id", a.userId);
      const aCount = aRows.error ? 0 : (aRows.data?.length ?? 0);

      const bRows = await b.client
        .from(table)
        .select("user_id")
        .eq("user_id", a.userId);
      check(
        `B cannot read A's ${table}`,
        noRows(bRows) && !bRows.error,
        aCount === 0
          ? "VACUOUS: A has no rows here — seed per docs/SECURITY.md §4 and re-run"
          : `A has ${aCount} row(s), B saw ${bRows.data?.length ?? 0}`,
      );
    }

    // B must not modify A's settings either (grant exists, policy must block).
    const bSettingsUpdate = await b.client
      .from("user_settings")
      .update({ auto_apply_enabled: true })
      .eq("user_id", a.userId)
      .select("user_id");
    check("B cannot update A's user_settings (0 rows affected)",
      noRows(bSettingsUpdate) && !bSettingsUpdate.error);

    // --- gmail_connections: nobody client-side may read it, ever. ---
    // Select only user_id so that even a broken schema cannot make this
    // script handle token material. Permission-denied error OR empty
    // result both count as "cannot read"; any returned row is a FAIL.
    for (const [label, who] of [["A", a], ["B", b]]) {
      const res = await who.client
        .from("gmail_connections")
        .select("user_id")
        .limit(5);
      check(`${label} cannot read gmail_connections`,
        noRows(res),
        res.error ? `blocked with error (expected): ${res.error.code ?? ""}`.trim() : "");
    }

    const anon = makeClient();
    const anonApps = await anon.from("applications").select("id").limit(5);
    check("unauthenticated client cannot read applications", noRows(anonApps));
    const anonGmail = await anon
      .from("gmail_connections")
      .select("user_id")
      .limit(5);
    check("unauthenticated client cannot read gmail_connections",
      noRows(anonGmail));
  } finally {
    // Cleanup: A deletes the application it created. (user_settings has no
    // delete grant for authenticated users by design; the row is harmless
    // in a test project and cascades if the test user is deleted.)
    if (applicationId) {
      const cleanup = await a.client
        .from("applications")
        .delete()
        .eq("id", applicationId)
        .select("id");
      check("cleanup: A deleted its test application",
        !cleanup.error && cleanup.data?.length === 1,
        cleanup.error ? cleanup.error.message : "");
    }
    await a.client.auth.signOut().catch(() => {});
    await b.client.auth.signOut().catch(() => {});
  }

  console.log(`\n${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    console.log(
      "RLS ISOLATION FAILED — do not launch on this schema. " +
        "Re-apply supabase/schema.sql and investigate every FAIL above.",
    );
    process.exit(1);
  }
  console.log("RLS isolation checks passed for this project/schema.");
}

main().catch((err) => {
  console.error(`ERROR  ${err.message}`);
  process.exit(1);
});
