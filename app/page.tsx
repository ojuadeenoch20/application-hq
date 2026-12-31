"use client";

/**
 * Oppfolio — single-page client app.
 *
 * Two strictly separate modes:
 *  - REAL: Supabase email/password auth + `applications` table CRUD.
 *    Gmail panel talks defensively to /api/gmail/* (built separately);
 *    if those routes 404 the UI explains and offers the demo instead.
 *  - DEMO: fully self-contained sample data held in local state only.
 *    Nothing in demo mode ever writes to Supabase.
 */

import { CSSProperties, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { validatePassword } from "@/lib/security/validate";
import {
  RESET_EXPIRED_MESSAGE,
  RESET_NEUTRAL_MESSAGE,
  isRecoveryLanding,
  recoveryLinkError,
  validateNewPassword,
} from "@/lib/auth/password-reset";

/* ------------------------------------------------------------------ types */

const STATUSES = [
  "Interested", "Preparing", "Submitted", "Assessment",
  "Interview", "Offer", "Rejected", "Withdrawn",
] as const;
const PIPELINE = ["Interested", "Preparing", "Submitted", "Assessment", "Interview", "Offer"] as const;
const CATEGORIES = ["Job", "Internship", "Scholarship", "Fellowship", "Grant", "Competition", "Other"] as const;

type Status = (typeof STATUSES)[number];
type View = "overview" | "applications" | "gmail" | "activity" | "settings";
type SortKey = "deadline" | "recent" | "title" | "status";

interface AppRow {
  id: string;
  title: string;
  organization: string;
  category: string;
  status: string;
  deadline: string | null;
  next_action: string | null;
}

interface Suggestion {
  id: string;
  appId: string;
  appTitle: string;
  organization: string;
  fromStatus: string;
  toStatus: string;
  confidence: number; // 0–100
  subject: string;
  sender: string;
  snippet: string;
  reason: string;
  nextAction?: string;
  state: "pending" | "approved" | "rejected" | "auto";
}

interface Discovered {
  id: string;
  company: string;
  role: string;
  category: string;
  status: string;
  confidence: number; // 0-100
  subject: string;
  sender: string;
  snippet: string;
  when: string;
  emailCount: number;
  state: "pending" | "accepted" | "dismissed";
}

interface SampleEmail {
  id: string;
  sender: string;
  subject: string;
  snippet: string;
  when: string;
  matched: boolean;
}

interface ActivityItem {
  id: string;
  icon: string;
  text: string;
  when: string;
}

interface Notice { kind: "info" | "error" | "success"; text: string }
interface SessionLike { user: { id: string; email?: string } }
type Db = ReturnType<typeof createClient>;

/* ---------------------------------------------------------------- helpers */

let uidCounter = 0;
const uid = (prefix: string) => `${prefix}-${Date.now()}-${++uidCounter}`;

function isoDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function fmtDate(iso: string | null): string {
  if (!iso) return "No deadline";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** Whole days from today until the deadline (negative = overdue). */
function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const today = new Date(new Date().toDateString()).getTime();
  const due = new Date(`${iso}T00:00:00`).getTime();
  if (Number.isNaN(due)) return null;
  return Math.round((due - today) / 86_400_000);
}

function deadlineChip(iso: string | null): { label: string; cls: string } | null {
  const d = daysUntil(iso);
  if (d === null) return null;
  if (d < 0) return { label: `⚠ ${Math.abs(d)}d overdue`, cls: "chip urgent" };
  if (d === 0) return { label: "⏰ Due today", cls: "chip urgent" };
  if (d === 1) return { label: "⏰ Due tomorrow", cls: "chip urgent" };
  if (d <= 3) return { label: `⏰ ${d} days left`, cls: "chip soon" };
  if (d <= 7) return { label: `${d} days left`, cls: "chip soon" };
  return { label: `${d} days left`, cls: "chip" };
}

const AVATAR_GRADIENTS = [
  "linear-gradient(135deg,#d63c14,#b45309)",
  "linear-gradient(135deg,#db2777,#f59e0b)",
  "linear-gradient(135deg,#0891b2,#10b981)",
  "linear-gradient(135deg,#4f46e5,#06b6d4)",
  "linear-gradient(135deg,#be123c,#7c3aed)",
  "linear-gradient(135deg,#b45309,#db2777)",
  "linear-gradient(135deg,#047857,#0891b2)",
  "linear-gradient(135deg,#1d4ed8,#7c3aed)",
];

function avatarStyle(org: string): CSSProperties {
  let hash = 0;
  for (let i = 0; i < org.length; i++) hash = (hash * 31 + org.charCodeAt(i)) >>> 0;
  return { background: AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length] };
}

function initials(org: string): string {
  return org.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
}

const CATEGORY_ICON: Record<string, string> = {
  Job: "💼", Internship: "🌱", Scholarship: "🎓", Fellowship: "🔬",
  Grant: "💷", Competition: "🏆", Other: "✦",
};

/** Defensive fetch for the Gmail API routes (may not exist yet in some builds). */
async function apiFetch(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: unknown }> {
  try {
    const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...init });
    let data: unknown = null;
    try { data = await res.json(); } catch { /* non-JSON body is fine */ }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
function pickStr(r: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) if (typeof r[k] === "string" && r[k]) return r[k] as string;
  return "";
}

/** Normalise whatever shape /api/gmail/suggestions returns into our Suggestion type. */
function normaliseSuggestions(data: unknown, apps: AppRow[]): Suggestion[] {
  const list = Array.isArray(data) ? data : (asRecord(data).suggestions as unknown);
  if (!Array.isArray(list)) return [];
  return list.map((raw, i) => {
    const r = asRecord(raw);
    const appRow = asRecord(r.application);
    const mail = asRecord(r.email_event ?? r.emailEvent);
    const appId = pickStr(r, "application_id", "applicationId", "appId", "app_id") || pickStr(appRow, "id");
    const app = apps.find((a) => a.id === appId);
    const rawConf = typeof r.confidence === "number" ? r.confidence : 0;
    return {
      id: pickStr(r, "id") || `suggestion-${i}`,
      appId,
      appTitle: pickStr(r, "application_title", "appTitle", "title") || pickStr(appRow, "title") || app?.title || pickStr(mail, "parsed_role") || "Application",
      organization: pickStr(r, "organization", "organisation") || pickStr(appRow, "organization") || app?.organization || pickStr(mail, "parsed_company"),
      fromStatus: pickStr(r, "previous_status", "from_status", "fromStatus", "current_status") || app?.status || "—",
      toStatus: pickStr(r, "proposed_status", "to_status", "toStatus", "suggested_status"),
      confidence: rawConf <= 1 ? Math.round(rawConf * 100) : Math.round(rawConf),
      subject: pickStr(r, "subject", "email_subject") || pickStr(mail, "subject") || "(no subject)",
      sender: pickStr(r, "sender", "from", "email_from") || pickStr(mail, "sender"),
      snippet: pickStr(r, "snippet", "preview", "excerpt") || pickStr(mail, "snippet"),
      reason: pickStr(r, "reason", "explanation") || "Matched from a recruiting email.",
      nextAction: pickStr(r, "next_action", "nextAction") || undefined,
      state: "pending" as const,
    };
  }).filter((x) => x.toStatus);
}

/** Normalise /api/gmail/discovered rows into our Discovered type. */
function normaliseDiscovered(data: unknown): Discovered[] {
  const list = Array.isArray(data) ? data : (asRecord(data).discovered as unknown);
  if (!Array.isArray(list)) return [];
  return list.map((raw, i) => {
    const r = asRecord(raw);
    const rawConf = typeof r.confidence === "number" ? r.confidence : 0;
    const seen = pickStr(r, "last_seen_at", "lastSeenAt");
    return {
      id: pickStr(r, "id") || `discovered-${i}`,
      company: pickStr(r, "company", "organization", "organisation"),
      role: pickStr(r, "role", "title") || "Application",
      category: pickStr(r, "category") || "Other",
      status: pickStr(r, "inferred_status", "inferredStatus", "status"),
      confidence: rawConf <= 1 ? Math.round(rawConf * 100) : Math.round(rawConf),
      subject: pickStr(r, "source_subject", "subject") || "(no subject)",
      sender: pickStr(r, "source_sender", "sender"),
      snippet: pickStr(r, "source_snippet", "snippet"),
      when: seen ? new Date(seen).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "",
      emailCount: typeof r.email_count === "number" ? r.email_count : 1,
      state: "pending" as const,
    };
  }).filter((d) => d.company && d.status);
}

/* --------------------------------------------------------------- demo seed */
/* Sample data lives ONLY in component state. Deadlines are relative to
   today so the demo always looks alive. Organisations are fictional. */

function demoApps(): AppRow[] {
  return [
    { id: "demo-1", title: "AI Engineering Intern", organization: "NovaMind AI", category: "Internship", status: "Submitted", deadline: isoDaysFromNow(12), next_action: "Watch inbox for assessment invite" },
    { id: "demo-2", title: "Software Engineering Intern", organization: "FinchPay", category: "Internship", status: "Assessment", deadline: isoDaysFromNow(4), next_action: "Finish timed coding assessment" },
    { id: "demo-3", title: "Global Excellence Scholarship", organization: "Hartwell Foundation", category: "Scholarship", status: "Preparing", deadline: isoDaysFromNow(2), next_action: "Upload transcript and submit" },
    { id: "demo-4", title: "ML Research Fellowship", organization: "Institute for Applied AI", category: "Fellowship", status: "Interview", deadline: isoDaysFromNow(6), next_action: "Prepare research proposal walkthrough" },
    { id: "demo-5", title: "Frontend Developer", organization: "BrightCart", category: "Job", status: "Interested", deadline: isoDaysFromNow(18), next_action: "Tailor CV to the job spec" },
    { id: "demo-6", title: "Data Science Intern", organization: "HealthBridge", category: "Internship", status: "Submitted", deadline: isoDaysFromNow(9), next_action: "Follow up if no reply by Friday" },
    { id: "demo-7", title: "Future Leaders Grant", organization: "Meridian Trust", category: "Grant", status: "Preparing", deadline: isoDaysFromNow(-1), next_action: "Draft project budget section" },
    { id: "demo-8", title: "Product Engineering Intern", organization: "Loopwork", category: "Internship", status: "Offer", deadline: isoDaysFromNow(5), next_action: "Review offer letter and reply" },
  ];
}

function demoSuggestions(): Suggestion[] {
  return [
    {
      id: "demo-s1", appId: "demo-2", appTitle: "Software Engineering Intern", organization: "FinchPay",
      fromStatus: "Assessment", toStatus: "Interview", confidence: 96,
      subject: "Next step: interview invitation — Software Engineering Intern",
      sender: "recruiting@finchpay.example",
      snippet: "Great news — we'd like to invite you to a 45-minute interview with the engineering team next week…",
      reason: "Sender matches FinchPay recruiting and the email explicitly invites you to interview.",
      nextAction: "Pick an interview slot from the scheduling link",
      state: "pending",
    },
    {
      id: "demo-s2", appId: "demo-3", appTitle: "Global Excellence Scholarship", organization: "Hartwell Foundation",
      fromStatus: "Preparing", toStatus: "Submitted", confidence: 91,
      subject: "Application received — Global Excellence Scholarship",
      sender: "scholarships@hartwell.example",
      snippet: "Thank you. Your application has been received and is now under review. Reference HW-2026-4417…",
      reason: "Submission confirmation with an application reference number.",
      nextAction: "Wait for shortlist decision",
      state: "pending",
    },
    {
      id: "demo-s3", appId: "demo-1", appTitle: "AI Engineering Intern", organization: "NovaMind AI",
      fromStatus: "Submitted", toStatus: "Assessment", confidence: 88,
      subject: "Your NovaMind application: online assessment inside",
      sender: "talent@novamind.example",
      snippet: "You've progressed to the next stage. Please complete the online assessment within 7 days…",
      reason: "Assessment invitation from the NovaMind talent team.",
      nextAction: "Complete online assessment within 7 days",
      state: "pending",
    },
    {
      id: "demo-s4", appId: "demo-6", appTitle: "Data Science Intern", organization: "HealthBridge",
      fromStatus: "Submitted", toStatus: "Rejected", confidence: 74,
      subject: "Update on your Data Science Intern application",
      sender: "no-reply@healthbridge.example",
      snippet: "After careful consideration, we won't be moving forward with your application on this occasion…",
      reason: "Wording looks like a rejection, but it came from a no-reply address — worth a human check.",
      state: "pending",
    },
  ];
}

function demoDiscovered(): Discovered[] {
  return [
    {
      id: "demo-d1", company: "Cobalt Finance", role: "Graduate Analyst", category: "Job",
      status: "Offer", confidence: 95,
      subject: "Your offer letter from Cobalt Finance",
      sender: "hiring@cobaltfinance.example",
      snippet: "Congratulations! We are pleased to offer you the Graduate Analyst position…",
      when: "2 days ago", emailCount: 1, state: "pending",
    },
    {
      id: "demo-d2", company: "Marlin Retail Group", role: "Operations Associate", category: "Job",
      status: "Rejected", confidence: 92,
      subject: "Update on your application to Marlin Retail Group",
      sender: "careers@marlinretail.example",
      snippet: "We have decided to move forward with other candidates…",
      when: "Yesterday", emailCount: 2, state: "pending",
    },
    {
      id: "demo-d3", company: "Aurora Trust", role: "Future Leaders Scholarship", category: "Scholarship",
      status: "Submitted", confidence: 90,
      subject: "Application received — Future Leaders Scholarship",
      sender: "scholarships@auroratrust.example",
      snippet: "Thank you for applying. We have received your application…",
      when: "3 days ago", emailCount: 1, state: "pending",
    },
  ];
}

function demoEmails(): SampleEmail[] {
  return [
    { id: "demo-e1", sender: "recruiting@finchpay.example", subject: "Next step: interview invitation — Software Engineering Intern", snippet: "Great news — we'd like to invite you to a 45-minute interview…", when: "2h ago", matched: true },
    { id: "demo-e2", sender: "scholarships@hartwell.example", subject: "Application received — Global Excellence Scholarship", snippet: "Thank you. Your application has been received…", when: "5h ago", matched: true },
    { id: "demo-e3", sender: "talent@novamind.example", subject: "Your NovaMind application: online assessment inside", snippet: "You've progressed to the next stage…", when: "Yesterday", matched: true },
    { id: "demo-e4", sender: "no-reply@healthbridge.example", subject: "Update on your Data Science Intern application", snippet: "After careful consideration, we won't be moving forward…", when: "Yesterday", matched: true },
    { id: "demo-e5", sender: "newsletter@techdigest.example", subject: "This week in AI: 12 stories", snippet: "Your weekly roundup of models, papers and tools…", when: "2 days ago", matched: false },
    { id: "demo-e6", sender: "receipts@railbook.example", subject: "Your train receipt", snippet: "Thanks for booking. Your e-ticket is attached…", when: "3 days ago", matched: false },
  ];
}

function demoActivity(): ActivityItem[] {
  return [
    { id: "demo-a1", icon: "🎉", text: "Loopwork moved to Offer — congratulations!", when: "Yesterday" },
    { id: "demo-a2", icon: "🎤", text: "Institute for Applied AI moved to Interview", when: "2 days ago" },
    { id: "demo-a3", icon: "📨", text: "AI Engineering Intern at NovaMind AI marked Submitted", when: "4 days ago" },
    { id: "demo-a4", icon: "➕", text: "Added Future Leaders Grant at Meridian Trust", when: "Last week" },
  ];
}

const NAV: { view: View; label: string; icon: string }[] = [
  { view: "overview", label: "Overview", icon: "▦" },
  { view: "applications", label: "Applications", icon: "▤" },
  { view: "gmail", label: "Gmail sync", icon: "✉" },
  { view: "activity", label: "Activity", icon: "↺" },
  { view: "settings", label: "Settings", icon: "⚙" },
];

const AUTO_UPDATE_THRESHOLD = 90;

/* ------------------------------------------------------------------- page */

export default function Home() {
  // Supabase client may throw when env vars are absent — demo must still work.
  const db = useMemo<Db | null>(() => {
    try { return createClient(); } catch { return null; }
  }, []);

  const [session, setSession] = useState<SessionLike | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [demo, setDemo] = useState(false);
  const [view, setView] = useState<View>("overview");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");

  // auth form
  const [authMode, setAuthMode] = useState<"signup" | "signin" | "reset">("signup");
  const [recovery, setRecovery] = useState(false); // arrived via reset email link
  const [resetExpired, setResetExpired] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  // application data — real rows and demo rows are never mixed
  const [rows, setRows] = useState<AppRow[]>([]);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [demoRows, setDemoRows] = useState<AppRow[]>([]);
  const apps = demo ? demoRows : rows;

  // list controls
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("All");
  const [categoryFilter, setCategoryFilter] = useState<string>("All");
  const [sort, setSort] = useState<SortKey>("deadline");

  // add / edit modal
  const [modal, setModal] = useState<{ mode: "add" } | { mode: "edit"; app: AppRow } | null>(null);
  const [form, setForm] = useState({ title: "", organization: "", category: "Internship", status: "Interested", deadline: "", next_action: "" });
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  // gmail
  const [gmailConnected, setGmailConnected] = useState(false);
  const [gmailEmail, setGmailEmail] = useState("");
  const [gmailAvailable, setGmailAvailable] = useState<boolean | null>(null); // real API reachable?
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [demoSynced, setDemoSynced] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [discovered, setDiscovered] = useState<Discovered[]>([]);
  const [lookbackDays, setLookbackDays] = useState<15 | 30 | 90>(15);
  const [emails, setEmails] = useState<SampleEmail[]>([]);
  const [autoUpdate, setAutoUpdate] = useState(false);

  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [mfaEnrolled, setMfaEnrolled] = useState<boolean | null>(null);
  const [mfaQr, setMfaQr] = useState<string>("");
  const [mfaSecret, setMfaSecret] = useState<string>("");
  const [mfaFactorId, setMfaFactorId] = useState<string>("");
  const [mfaCode, setMfaCode] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleting, setDeleting] = useState(false);
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = useCallback((kind: Notice["kind"], text: string) => setNotice({ kind, text }), []);
  const log = useCallback((icon: string, text: string) => {
    setActivity((prev) => [{ id: uid("act"), icon, text, when: "Just now" }, ...prev].slice(0, 60));
  }, []);

  /* theme */
  useEffect(() => {
    const current = document.documentElement.dataset.theme;
    setTheme(current === "dark" ? "dark" : "light");
    try { setAutoUpdate((localStorage.getItem("oppfolio-auto-update") ?? localStorage.getItem("ahq-auto-update")) === "1"); } catch { /* private mode */ }
  }, []);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("oppfolio-theme", next); } catch { /* ignore */ }
  }

  function toggleAutoUpdate(on: boolean) {
    setAutoUpdate(on);
    try { localStorage.setItem("oppfolio-auto-update", on ? "1" : "0"); } catch { /* ignore */ }
    if (!demo && session?.user) {
      void apiFetch("/api/gmail/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoApplyEnabled: on, autoApplyThreshold: AUTO_UPDATE_THRESHOLD / 100 }),
      }).then(({ ok }) => { if (!ok) say("error", "Couldn't save that setting on the server — it will apply to this session only."); });
    }
    say("info", on
      ? `Auto-update on: suggestions at ${AUTO_UPDATE_THRESHOLD}%+ confidence will be applied during sync. Everything else still asks you first.`
      : "Auto-update off: every suggested change will wait for your approval.");
  }

  /* auth session */
  useEffect(() => {
    if (!db) { setAuthLoading(false); return; }
    let mounted = true;
    db.auth.getSession()
      .then(({ data }) => { if (mounted) { setSession(data.session); setAuthLoading(false); } })
      .catch(() => { if (mounted) setAuthLoading(false); });
    const { data } = db.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "PASSWORD_RECOVERY") { setRecovery(true); setResetExpired(false); }
    });
    return () => { mounted = false; data.subscription.unsubscribe(); };
  }, [db]);

  /* password-recovery landing: ?reset=1 marker or Supabase hash */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const { search, hash } = window.location;
    if (!isRecoveryLanding(search, hash)) return;
    if (recoveryLinkError(search, hash)) {
      setAuthMode("reset");
      setResetExpired(true);
      return;
    }
    // Session may already exist (link processed before listener attached);
    // PASSWORD_RECOVERY event covers the rest. If no session arrives,
    // the expired-link notice shows once auth loading finishes.
    setRecovery(true);
  }, []);

  useEffect(() => {
    if (recovery && !authLoading && !session) {
      const t = setTimeout(() => {
        setRecovery(false);
        setAuthMode("reset");
        setResetExpired(true);
      }, 2500);
      return () => clearTimeout(t);
    }
  }, [recovery, authLoading, session]);

  const loadRows = useCallback(async () => {
    if (!db) return;
    setRowsLoading(true);
    const { data, error } = await db
      .from("applications")
      .select("id,title,organization,category,status,deadline,next_action")
      .order("created_at", { ascending: false });
    setRowsLoading(false);
    if (error) say("error", `Couldn't load your applications: ${error.message}`);
    else setRows((data ?? []) as AppRow[]);
  }, [db, say]);

  useEffect(() => {
    if (session?.user && !demo) void loadRows();
    if (!session) setRows([]);
  }, [session, demo, loadRows]);

  /* real Gmail status — defensive: routes may not exist in this build */
  const checkGmailStatus = useCallback(async () => {
    const { ok, status, data } = await apiFetch("/api/gmail/status");
    if (!ok) { setGmailAvailable(status === 404 || status === 0 ? false : null); return; }
    const r = asRecord(data);
    setGmailAvailable(true);
    setGmailConnected(Boolean(r.connected ?? r.isConnected));
    setGmailEmail(pickStr(r, "email", "gmail_email", "account", "gmailAddress", "gmail_address"));
    setLastSync(pickStr(r, "lastSyncAt", "last_sync_at", "lastSync", "lastSyncedAt") || null);
    const settings = asRecord(r.settings);
    if (typeof settings.autoApplyEnabled === "boolean") setAutoUpdate(settings.autoApplyEnabled);
    if (settings.lookbackDays === 15 || settings.lookbackDays === 30 || settings.lookbackDays === 90)
      setLookbackDays(settings.lookbackDays);
  }, []);

  const loadDiscovered = useCallback(async () => {
    const { ok, data } = await apiFetch("/api/gmail/discovered");
    if (ok) setDiscovered(normaliseDiscovered(data));
  }, []);

  useEffect(() => {
    if (session?.user && !demo) { void checkGmailStatus(); void loadDiscovered(); }
  }, [session, demo, checkGmailStatus, loadDiscovered]);

  /* real activity timeline from the server (Gmail + manual events) */
  const loadActivity = useCallback(async () => {
    const { ok, data } = await apiFetch("/api/gmail/activity");
    if (!ok) return;
    const list = asRecord(data).activity;
    if (!Array.isArray(list)) return;
    const iconFor = (source: string, type: string) =>
      source === "gmail" ? "✉️" : type.includes("delete") ? "🗑️" : type.includes("status") ? "✅" : "•";
    setActivity(list.map((raw) => {
      const r = asRecord(raw);
      const created = pickStr(r, "created_at", "createdAt");
      return {
        id: pickStr(r, "id") || uid("act"),
        icon: iconFor(pickStr(r, "source"), pickStr(r, "event_type", "eventType")),
        text: pickStr(r, "summary") || "Activity",
        when: created ? new Date(created).toLocaleString() : "",
      };
    }));
  }, []);

  useEffect(() => {
    if (session?.user && !demo) void loadActivity();
  }, [session, demo, loadActivity]);

  /* MFA (TOTP) status via Supabase Auth */
  const refreshMfaStatus = useCallback(async () => {
    if (!db || demo || !session?.user) { setMfaEnrolled(null); return; }
    try {
      const { data, error } = await db.auth.mfa.listFactors();
      if (error) { setMfaEnrolled(null); return; }
      setMfaEnrolled((data?.totp ?? []).some((f) => f.status === "verified"));
    } catch { setMfaEnrolled(null); }
  }, [db, demo, session]);

  useEffect(() => { void refreshMfaStatus(); }, [refreshMfaStatus]);

  async function startMfaEnrol() {
    if (!db) return;
    try {
      const { data, error } = await db.auth.mfa.enroll({ factorType: "totp", friendlyName: "Oppfolio" });
      if (error || !data) { say("error", "Couldn't start two-factor setup. Please try again."); return; }
      setMfaFactorId(data.id);
      setMfaQr(data.totp?.qr_code ?? "");
      setMfaSecret(data.totp?.secret ?? "");
    } catch { say("error", "Couldn't start two-factor setup. Please try again."); }
  }

  async function verifyMfaEnrol() {
    if (!db || !mfaFactorId) return;
    try {
      const challenge = await db.auth.mfa.challenge({ factorId: mfaFactorId });
      if (challenge.error || !challenge.data) { say("error", "Couldn't verify that code. Please try again."); return; }
      const { error } = await db.auth.mfa.verify({
        factorId: mfaFactorId,
        challengeId: challenge.data.id,
        code: mfaCode.trim(),
      });
      if (error) { say("error", "That code didn't match — check your authenticator app and try again."); return; }
      setMfaQr(""); setMfaSecret(""); setMfaCode(""); setMfaFactorId("");
      say("success", "Two-factor authentication is on. You'll be asked for a code when you sign in.");
      void refreshMfaStatus();
    } catch { say("error", "Couldn't verify that code. Please try again."); }
  }

  async function deleteMyAccount() {
    if (demo) { say("info", "Demo mode has no account to delete — exit demo to manage your real account."); return; }
    if (deleteConfirm !== "DELETE" || !deletePassword) {
      say("error", 'Type DELETE and re-enter your password to confirm account deletion.');
      return;
    }
    setDeleting(true);
    try {
      const { ok, data } = await apiFetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: deleteConfirm, password: deletePassword }),
      });
      if (!ok) {
        say("error", pickStr(asRecord(data), "error") || "Account deletion failed. Nothing was deleted.");
        return;
      }
      await db?.auth.signOut().catch(() => undefined);
      setSession(null);
      setRows([]); setActivity([]); setSuggestions([]); setDiscovered([]);
      setDeleteConfirm(""); setDeletePassword("");
      say("success", "Your account and data have been deleted. Gmail access was revoked.");
    } finally { setDeleting(false); }
  }

  useEffect(() => () => { if (scanTimer.current) clearTimeout(scanTimer.current); }, []);

  /* ---------------------------------------------------------- demo entry */

  function enterDemo() {
    setDemoRows(demoApps());
    setSuggestions([]);
    setDiscovered([]);
    setEmails([]);
    setActivity(demoActivity());
    setGmailConnected(false);
    setGmailEmail("");
    setLastSync(null);
    setDemoSynced(false);
    setDemo(true);
    setView("overview");
    setNotice(null);
  }

  function exitDemo() {
    setDemo(false);
    setDemoRows([]);
    setSuggestions([]);
    setDiscovered([]);
    setEmails([]);
    setActivity([]);
    setGmailConnected(false);
    setView("overview");
    setNotice(null);
    if (session?.user) { void loadRows(); void checkGmailStatus(); }
  }

  /* ---------------------------------------------------------------- auth */

  async function handleAuth(e: FormEvent) {
    e.preventDefault();
    if (!db) { say("error", "Sign-in isn't configured in this build yet — try the demo instead."); return; }
    if (authMode === "signup") {
      const policyError = validatePassword(password);
      if (policyError) { say("error", policyError); return; }
    }
    setAuthBusy(true);
    setNotice(null);
    try {
      const result = authMode === "signup"
        ? await db.auth.signUp({ email: email.trim(), password })
        : await db.auth.signInWithPassword({ email: email.trim(), password });
      if (result.error) say("error", result.error.message);
      else if (authMode === "signup" && !result.data.session)
        say("success", "Account created. Check your email to confirm, then sign in.");
      else say("success", authMode === "signup" ? "Welcome to Oppfolio!" : "Welcome back!");
    } catch {
      say("error", "Something went wrong reaching the sign-in service. Please try again.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleResetRequest(e: FormEvent) {
    e.preventDefault();
    if (!db) { say("error", "Sign-in isn't configured in this build yet — try the demo instead."); return; }
    setAuthBusy(true);
    setNotice(null);
    setResetExpired(false);
    try {
      await db.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/?reset=1`,
      });
    } catch {
      // Deliberately swallowed: same neutral message either way (anti-enumeration).
    } finally {
      setAuthBusy(false);
      say("success", RESET_NEUTRAL_MESSAGE);
    }
  }

  async function handleSetNewPassword(e: FormEvent) {
    e.preventDefault();
    if (!db) return;
    const policyError = validateNewPassword(password, confirmPassword);
    if (policyError) { say("error", policyError); return; }
    setAuthBusy(true);
    setNotice(null);
    try {
      const { error } = await db.auth.updateUser({ password });
      if (error) {
        say("error", "Couldn't update your password. The reset link may have expired — request a new one.");
        setRecovery(false);
        setAuthMode("reset");
        setResetExpired(true);
      } else {
        setPassword("");
        setConfirmPassword("");
        setRecovery(false);
        window.history.replaceState(null, "", window.location.pathname);
        say("success", "Password updated. Welcome back to Oppfolio!");
      }
    } catch {
      say("error", "Something went wrong updating your password. Please try again.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    if (demo) { exitDemo(); return; }
    await db?.auth.signOut();
    setSession(null);
    setView("overview");
  }

  /* ------------------------------------------------------------- CRUD */

  function openAdd() {
    setForm({ title: "", organization: "", category: "Internship", status: "Interested", deadline: "", next_action: "" });
    setFormErrors({});
    setModal({ mode: "add" });
  }

  function openEdit(app: AppRow) {
    setForm({
      title: app.title, organization: app.organization, category: app.category,
      status: app.status, deadline: app.deadline ?? "", next_action: app.next_action ?? "",
    });
    setFormErrors({});
    setModal({ mode: "edit", app });
  }

  function validateForm(): boolean {
    const errors: Record<string, string> = {};
    if (form.title.trim().length < 2) errors.title = "Give the opportunity a title (at least 2 characters).";
    if (form.title.trim().length > 120) errors.title = "Keep the title under 120 characters.";
    if (form.organization.trim().length < 2) errors.organization = "Which organisation is this with?";
    if (form.deadline && Number.isNaN(new Date(`${form.deadline}T00:00:00`).getTime()))
      errors.deadline = "That deadline doesn't look like a valid date.";
    if (form.next_action.trim().length > 240) errors.next_action = "Keep the next action under 240 characters.";
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function saveApp(e: FormEvent) {
    e.preventDefault();
    if (!modal || !validateForm()) return;
    const payload = {
      title: form.title.trim(),
      organization: form.organization.trim(),
      category: form.category,
      status: form.status,
      deadline: form.deadline || null,
      next_action: form.next_action.trim() || null,
    };
    setSaving(true);
    try {
      if (demo) {
        if (modal.mode === "add") {
          setDemoRows((prev) => [{ id: uid("demo"), ...payload }, ...prev]);
          log("➕", `Added ${payload.title} at ${payload.organization} (demo)`);
          say("success", "Added to your demo workspace. Demo data is never saved to an account.");
        } else {
          setDemoRows((prev) => prev.map((a) => (a.id === modal.app.id ? { ...a, ...payload } : a)));
          log("✏️", `Updated ${payload.title} at ${payload.organization} (demo)`);
          say("success", "Demo application updated.");
        }
        setModal(null);
        return;
      }
      if (!db || !session) { say("error", "You need to be signed in to save."); return; }
      const result = modal.mode === "add"
        ? await db.from("applications").insert({ user_id: session.user.id, ...payload })
        : await db.from("applications").update(payload).eq("id", modal.app.id);
      if (result.error) { say("error", result.error.message); return; }
      log(modal.mode === "add" ? "➕" : "✏️",
        `${modal.mode === "add" ? "Added" : "Updated"} ${payload.title} at ${payload.organization}`);
      say("success", modal.mode === "add" ? "Application added. Good luck!" : "Changes saved.");
      setModal(null);
      await loadRows();
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(app: AppRow, status: string) {
    if (status === app.status) return;
    if (demo) {
      setDemoRows((prev) => prev.map((a) => (a.id === app.id ? { ...a, status } : a)));
      log("🔀", `${app.title} at ${app.organization} moved to ${status} (demo)`);
      say("success", `${app.organization} is now ${status}.`);
      return;
    }
    if (!db) return;
    setRows((prev) => prev.map((a) => (a.id === app.id ? { ...a, status } : a))); // optimistic
    const { error } = await db.from("applications").update({ status }).eq("id", app.id);
    if (error) { say("error", error.message); await loadRows(); }
    else log("🔀", `${app.title} at ${app.organization} moved to ${status}`);
  }

  async function removeApp(app: AppRow) {
    if (!window.confirm(`Delete “${app.title}” at ${app.organization}? This can't be undone.`)) return;
    if (demo) {
      setDemoRows((prev) => prev.filter((a) => a.id !== app.id));
      log("🗑️", `Deleted ${app.title} at ${app.organization} (demo)`);
      say("success", "Removed from the demo workspace.");
      return;
    }
    if (!db) return;
    const { error } = await db.from("applications").delete().eq("id", app.id);
    if (error) say("error", error.message);
    else { log("🗑️", `Deleted ${app.title} at ${app.organization}`); say("success", "Application deleted."); await loadRows(); }
  }

  async function exportData() {
    const data = demo ? demoRows : rows;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = demo ? "oppfolio-demo-export.json" : "oppfolio-export.json";
    a.click();
    URL.revokeObjectURL(url);
    say("success", "Your application data has been downloaded as JSON.");
  }

  /* ------------------------------------------------------------- Gmail */

  function connectGmail() {
    if (demo) {
      setGmailConnected(true);
      setGmailEmail("you@example.com (demo)");
      log("✉️", "Connected Gmail in demo mode (sample inbox, read-only)");
      say("success", "Demo Gmail connected. Hit “Sync now” to see suggested updates from sample recruiting emails.");
      return;
    }
    if (gmailAvailable === false) {
      say("error", "Gmail connection isn't available in this build yet. You can preview the full flow in demo mode.");
      return;
    }
    // Real OAuth hand-off: the API route redirects to Google's consent screen.
    window.location.href = "/api/gmail/connect?redirect=1";
  }

  async function disconnectGmail() {
    if (demo) {
      setGmailConnected(false);
      setGmailEmail("");
      setSuggestions([]);
      setDiscovered([]);
      setEmails([]);
      setDemoSynced(false);
      setLastSync(null);
      log("🔌", "Disconnected demo Gmail and cleared sample suggestions");
      say("success", "Demo Gmail disconnected. Sample suggestions cleared.");
      return;
    }
    const { ok } = await apiFetch("/api/gmail/disconnect", { method: "POST" });
    if (ok) {
      setGmailConnected(false);
      setGmailEmail("");
      setSuggestions([]);
      setDiscovered([]);
      say("success", "Gmail disconnected. Oppfolio can no longer read your inbox.");
      log("🔌", "Disconnected Gmail");
    } else {
      say("error", "Couldn't disconnect right now. You can also revoke access anytime in your Google Account permissions.");
    }
  }

  function applySuggestionLocally(s: Suggestion, auto: boolean) {
    const patch = (a: AppRow): AppRow =>
      a.id === s.appId ? { ...a, status: s.toStatus, next_action: s.nextAction ?? a.next_action } : a;
    if (demo) setDemoRows((prev) => prev.map(patch));
    else setRows((prev) => prev.map(patch));
    log(auto ? "🤖" : "✅",
      `${s.appTitle} at ${s.organization} moved ${s.fromStatus} → ${s.toStatus}${auto ? " (auto-updated from Gmail)" : " (approved from Gmail suggestion)"}`);
  }

  async function syncGmail() {
    if (!gmailConnected || scanning) return;
    setScanning(true);
    setNotice(null);

    if (demo) {
      // Simulated read-only scan of the sample inbox.
      scanTimer.current = setTimeout(() => {
        setScanning(false);
        setLastSync("Just now");
        if (demoSynced) {
          say("info", "Demo inbox re-scanned — no new recruiting emails since your last sync.");
          log("🔄", "Re-scanned demo Gmail (no new updates)");
          return;
        }
        setDemoSynced(true);
        setEmails(demoEmails());
        setDiscovered(demoDiscovered());
        const found = demoSuggestions();
        let autoApplied = 0;
        const resolved = found.map((s) => {
          if (autoUpdate && s.confidence >= AUTO_UPDATE_THRESHOLD) {
            autoApplied++;
            return { ...s, state: "auto" as const };
          }
          return s;
        });
        setSuggestions(resolved);
        resolved.filter((s) => s.state === "auto").forEach((s) => applySuggestionLocally(s, true));
        log("🔄", `Synced demo Gmail: ${found.length} suggested updates and 3 discovered applications found${autoApplied ? `, ${autoApplied} auto-applied` : ""}`);
        say("success", autoApplied
          ? `Sync complete. ${autoApplied} high-confidence update${autoApplied > 1 ? "s were" : " was"} auto-applied; the rest need your approval below.`
          : `Sync complete. ${found.length} suggested updates are waiting for your approval below.`);
      }, 1500);
      return;
    }

    const sync = await apiFetch("/api/gmail/sync", { method: "POST" });
    if (!sync.ok) {
      setScanning(false);
      say("error", sync.status === 404
        ? "Gmail sync isn't available in this build yet — nothing was changed."
        : "Gmail sync failed. Your applications were not changed; please try again.");
      return;
    }
    const [found, foundDiscovered] = await Promise.all([
      apiFetch("/api/gmail/suggestions"),
      apiFetch("/api/gmail/discovered"),
    ]);
    if (foundDiscovered.ok) setDiscovered(normaliseDiscovered(foundDiscovered.data));
    setScanning(false);
    setLastSync("Just now");
    if (found.ok) {
      const list = normaliseSuggestions(found.data, rows);
      setSuggestions(list);
      log("🔄", `Synced Gmail: ${list.length} suggested update${list.length === 1 ? "" : "s"} found`);
      const discoveredCount = foundDiscovered.ok ? normaliseDiscovered(foundDiscovered.data).length : 0;
      say(list.length || discoveredCount ? "success" : "info", list.length || discoveredCount
        ? `${list.length} suggested update${list.length === 1 ? "" : "s"} and ${discoveredCount} discovered application${discoveredCount === 1 ? "" : "s"} waiting for your review.`
        : `Inbox scanned (past ${lookbackDays} days) — no application updates found this time.`);
    } else {
      say("info", "Sync finished, but suggestions couldn't be loaded. Try syncing again.");
    }
    void loadRows(); // pick up any server-side auto-updates
    void loadActivity();
  }

  async function resolveSuggestion(s: Suggestion, approve: boolean) {
    if (!demo) {
      const { ok } = await apiFetch(`/api/gmail/suggestions/${encodeURIComponent(s.id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: approve ? "approve" : "reject" }) });
      if (!ok) {
        say("error", "That didn't go through — the suggestion is still waiting. Please try again.");
        return;
      }
      if (approve) { applySuggestionLocally(s, false); void loadRows(); }
      void loadActivity();
    } else if (approve) {
      applySuggestionLocally(s, false);
    }
    setSuggestions((prev) => prev.map((x) => (x.id === s.id ? { ...x, state: approve ? "approved" : "rejected" } : x)));
    if (!approve) log("🚫", `Rejected suggestion: ${s.organization} → ${s.toStatus} (status unchanged)`);
    say(approve ? "success" : "info", approve
      ? `${s.organization} is now ${s.toStatus}. Nice — one less thing to track by hand.`
      : `Suggestion dismissed. ${s.organization} stays ${s.fromStatus}.`);
  }

  async function resolveDiscovered(d: Discovered, approve: boolean) {
    if (!demo) {
      const { ok } = await apiFetch(`/api/gmail/discovered/${encodeURIComponent(d.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: approve ? "approve" : "dismiss" }),
      });
      if (!ok) {
        say("error", "That didn't go through — it's still waiting below. Please try again.");
        return;
      }
      if (approve) { void loadRows(); void loadActivity(); }
    } else if (approve) {
      setDemoRows((prev) => [{
        id: uid("demo"), title: d.role, organization: d.company,
        category: d.category, status: d.status, deadline: null,
        next_action: "Added from your inbox (demo)",
      }, ...prev]);
    }
    setDiscovered((prev) => prev.map((x) => (x.id === d.id ? { ...x, state: approve ? "accepted" : "dismissed" } : x)));
    log(approve ? "📥" : "🚫", approve
      ? `Added ${d.role} at ${d.company} from Gmail (${d.status})${demo ? " (demo)" : ""}`
      : `Dismissed discovered application: ${d.role} at ${d.company}`);
    say(approve ? "success" : "info", approve
      ? `${d.role} at ${d.company} is now in your portfolio as ${d.status}.`
      : `Dismissed. We won't suggest ${d.company} again.`);
  }

  function changeLookback(days: 15 | 30 | 90) {
    setLookbackDays(days);
    if (!demo && session?.user) {
      void apiFetch("/api/gmail/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lookbackDays: days }),
      }).then(({ ok }) => {
        if (!ok) say("error", "Couldn't save the scan window — it will apply to this session only.");
      });
    }
    say("info", `Next sync will scan the past ${days} days of application email.`);
  }

  /* ---------------------------------------------------------- derived */

  const stats = useMemo(() => ({
    total: apps.length,
    inProgress: apps.filter((a) => ["Submitted", "Assessment", "Interview"].includes(a.status)).length,
    offers: apps.filter((a) => a.status === "Offer").length,
    dueSoon: apps.filter((a) => { const d = daysUntil(a.deadline); return d !== null && d >= 0 && d <= 7; }).length,
    overdue: apps.filter((a) => { const d = daysUntil(a.deadline); return d !== null && d < 0 && !["Offer", "Rejected", "Withdrawn"].includes(a.status); }).length,
  }), [apps]);

  const pipelineCounts = useMemo(
    () => PIPELINE.map((stage) => ({ stage, count: apps.filter((a) => a.status === stage).length })),
    [apps],
  );

  const upcoming = useMemo(
    () => apps
      .filter((a) => a.deadline && !["Rejected", "Withdrawn"].includes(a.status))
      .sort((a, b) => (a.deadline! < b.deadline! ? -1 : 1))
      .slice(0, 5),
    [apps],
  );

  const visibleApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = apps.filter((a) =>
      (statusFilter === "All" || a.status === statusFilter) &&
      (categoryFilter === "All" || a.category === categoryFilter) &&
      (!q || `${a.title} ${a.organization} ${a.category} ${a.status}`.toLowerCase().includes(q)),
    );
    const sorted = [...filtered];
    switch (sort) {
      case "deadline":
        sorted.sort((a, b) => (a.deadline ?? "9999") < (b.deadline ?? "9999") ? -1 : 1);
        break;
      case "title":
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case "status":
        sorted.sort((a, b) => STATUSES.indexOf(a.status as Status) - STATUSES.indexOf(b.status as Status));
        break;
      default:
        break; // "recent" keeps source order (newest first)
    }
    return sorted;
  }, [apps, search, statusFilter, categoryFilter, sort]);

  const pendingSuggestions = suggestions.filter((s) => s.state === "pending");
  const pendingDiscovered = discovered.filter((d) => d.state === "pending");
  const signedIn = Boolean(session?.user);

  /* ------------------------------------------------------------ pieces */

  const themeButton = (
    <button type="button" className="icon-btn" onClick={toggleTheme}
      aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      title={theme === "dark" ? "Light mode" : "Dark mode"}>
      {theme === "dark" ? "☀️" : "🌙"}
    </button>
  );

  const noticeBar = notice && (
    <p className={`notice ${notice.kind === "info" ? "" : notice.kind}`} role={notice.kind === "error" ? "alert" : "status"} style={{ marginBottom: 18 }}>
      <span aria-hidden="true">{notice.kind === "error" ? "⚠️" : notice.kind === "success" ? "✅" : "ℹ️"}</span>
      <span>{notice.text}</span>
    </p>
  );

  function goToApplications(status: string) {
    setStatusFilter(status);
    setView("applications");
  }

  function renderAppCard(app: AppRow, index: number) {
    const chip = deadlineChip(app.deadline);
    return (
      <article className="app-card" key={app.id} style={{ animationDelay: `${Math.min(index, 8) * 0.04}s` }}>
        <div className="app-card-top">
          <span className="avatar" style={avatarStyle(app.organization)} aria-hidden="true">{initials(app.organization)}</span>
          <div style={{ minWidth: 0 }}>
            <h3>{app.title}</h3>
            <p className="org">{app.organization}</p>
          </div>
        </div>
        <div className="app-card-meta">
          <span className={`chip status-pill status-${app.status}`}>{app.status}</span>
          <span className="chip">{CATEGORY_ICON[app.category] ?? "✦"} {app.category}</span>
          {app.deadline && <span className="chip">📅 {fmtDate(app.deadline)}</span>}
          {chip && <span className={chip.cls}>{chip.label}</span>}
        </div>
        {app.next_action && <p className="next-action"><b>Next:</b> {app.next_action}</p>}
        <div className="app-card-foot">
          <label className="small" style={{ fontWeight: 700, color: "var(--faint)" }} htmlFor={`status-${app.id}`}>Move to</label>
          <select id={`status-${app.id}`} className="status-select" value={app.status}
            aria-label={`Change status of ${app.title} at ${app.organization}`}
            onChange={(e) => void changeStatus(app, e.target.value)}>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <span className="spacer" />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(app)}
            aria-label={`Edit ${app.title} at ${app.organization}`}>Edit</button>
          <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => void removeApp(app)}
            aria-label={`Delete ${app.title} at ${app.organization}`}>Delete</button>
        </div>
      </article>
    );
  }

  function renderSuggestion(s: Suggestion) {
    const resolved = s.state !== "pending";
    return (
      <article className={`suggestion ${resolved ? "resolved" : ""}`} key={s.id}>
        <div className="suggestion-top">
          <span className="avatar" style={avatarStyle(s.organization || s.appTitle)} aria-hidden="true">
            {initials(s.organization || s.appTitle)}
          </span>
          <h3>{s.appTitle}{s.organization ? <> · <span style={{ color: "var(--muted)", fontWeight: 600 }}>{s.organization}</span></> : null}</h3>
          <div className="confidence" aria-label={`${s.confidence}% confidence`}>
            <strong>{s.confidence}%</strong>
            <span>confidence</span>
          </div>
        </div>
        <div className="confidence-bar" aria-hidden="true">
          <div className="confidence-fill" style={{ width: `${s.confidence}%` }} />
        </div>
        <p className="status-change">
          <span className={`chip status-pill status-${s.fromStatus}`}>{s.fromStatus}</span>
          <span className="arrow" aria-hidden="true">→</span>
          <span className={`chip status-pill status-${s.toStatus}`}>{s.toStatus}</span>
          {s.state === "auto" && <span className="chip ok">🤖 Auto-updated</span>}
          {s.state === "approved" && <span className="chip ok">✅ Approved by you</span>}
          {s.state === "rejected" && <span className="chip">🚫 Rejected by you</span>}
        </p>
        <div className="email-quote">
          <span className="from">✉️ {s.sender || "Recruiting email"}{demo ? " · sample email" : ""}</span>
          <b>{s.subject}</b>
          {s.snippet && <span>“{s.snippet}”</span>}
        </div>
        <p className="small muted" style={{ margin: 0 }}><b style={{ color: "var(--text)" }}>Why we suggest this:</b> {s.reason}</p>
        {!resolved && (
          <div className="suggestion-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void resolveSuggestion(s, true)}>
              ✓ Approve — move to {s.toStatus}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void resolveSuggestion(s, false)}>
              ✕ Reject
            </button>
          </div>
        )}
      </article>
    );
  }

  function renderSuggestionsPanel() {
    if (suggestions.length === 0) return null;
    return (
      <section className="panel" aria-labelledby="suggestions-heading">
        <div className="panel-head">
          <div>
            <h2 id="suggestions-heading">Suggested updates {pendingSuggestions.length > 0 && <span className="nav-badge" style={{ display: "inline-grid", verticalAlign: "middle" }}>{pendingSuggestions.length}</span>}</h2>
            <p className="sub">From {demo ? "sample recruiting emails" : "your inbox"}. Nothing changes until you approve — unless auto-update is on for {AUTO_UPDATE_THRESHOLD}%+ matches.</p>
          </div>
        </div>
        {suggestions.map(renderSuggestion)}
      </section>
    );
  }

  function renderDiscoveredPanel() {
    if (!gmailConnected && discovered.length === 0) return null;
    return (
      <section className="panel" aria-labelledby="discovered-heading">
        <div className="panel-head">
          <div>
            <h2 id="discovered-heading">📥 Found in your inbox {pendingDiscovered.length > 0 && <span className="nav-badge" style={{ display: "inline-grid", verticalAlign: "middle" }}>{pendingDiscovered.length}</span>}</h2>
            <p className="sub">
              Applications from the past {lookbackDays} days that you haven't added yet.
              Nothing is tracked until you tap Add — dismiss anything that isn't yours and we won't suggest it again.
            </p>
          </div>
        </div>
        {discovered.length === 0 ? (
          <div className="empty">
            <span className="empty-icon" aria-hidden="true">🔍</span>
            <h3>No new applications found yet</h3>
            <p>Hit Sync now and Oppfolio will look through the past {lookbackDays} days of application email for opportunities you haven't added.</p>
          </div>
        ) : discovered.map((d) => {
          const resolved = d.state !== "pending";
          return (
            <article className={`suggestion ${resolved ? "resolved" : ""}`} key={d.id}>
              <div className="suggestion-top">
                <span className="avatar" style={avatarStyle(d.company)} aria-hidden="true">{initials(d.company)}</span>
                <h3>{d.role} · <span style={{ color: "var(--muted)", fontWeight: 600 }}>{d.company}</span></h3>
                <div className="confidence" aria-label={`${d.confidence}% confidence`}>
                  <strong>{d.confidence}%</strong>
                  <span>confidence</span>
                </div>
              </div>
              <div className="confidence-bar" aria-hidden="true">
                <div className="confidence-fill" style={{ width: `${d.confidence}%` }} />
              </div>
              <p className="status-change">
                <span className={`chip status-pill status-${d.status}`}>{d.status}</span>
                <span className="chip">{CATEGORY_ICON[d.category] ?? "✦"} {d.category}</span>
                {d.when && <span className="chip">📅 {d.when}</span>}
                {d.emailCount > 1 && <span className="chip">✉️ {d.emailCount} emails</span>}
                {d.state === "accepted" && <span className="chip ok">✅ Added by you</span>}
                {d.state === "dismissed" && <span className="chip">🚫 Dismissed by you</span>}
              </p>
              <div className="email-quote">
                <span className="from">✉️ {d.sender || "Recruiting email"}{demo ? " · sample email" : ""}</span>
                <b>{d.subject}</b>
                {d.snippet && <span>“{d.snippet}”</span>}
              </div>
              {!resolved && (
                <div className="suggestion-actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void resolveDiscovered(d, true)}>
                    ＋ Add to Oppfolio
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void resolveDiscovered(d, false)}>
                    ✕ Dismiss
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </section>
    );
  }

  function renderActivityList(limit?: number) {
    const items = limit ? activity.slice(0, limit) : activity;
    if (items.length === 0) {
      return (
        <div className="empty">
          <span className="empty-icon" aria-hidden="true">🌱</span>
          <h3>Nothing here yet</h3>
          <p>As you add applications, move statuses and approve Gmail suggestions, your journey will show up here.</p>
        </div>
      );
    }
    return (
      <div className="row-list">
        {items.map((item) => (
          <div className="list-row" key={item.id}>
            <span className="activity-dot" aria-hidden="true">{item.icon}</span>
            <div className="grow"><b style={{ whiteSpace: "normal", fontWeight: 600 }}>{item.text}</b><small>{item.when}</small></div>
          </div>
        ))}
      </div>
    );
  }

  /* ------------------------------------------------------------- views */

  function renderOverview() {
    return (
      <>
        <div className="stats" role="group" aria-label="Application summary">
          <button type="button" className="stat" onClick={() => goToApplications("All")}>
            <span className="stat-icon" aria-hidden="true">🎯</span>
            <strong>{stats.total}</strong><span>Opportunities tracked</span>
          </button>
          <button type="button" className="stat" onClick={() => goToApplications("Submitted")}>
            <span className="stat-icon" aria-hidden="true">🚀</span>
            <strong>{stats.inProgress}</strong><span>In progress</span>
          </button>
          <button type="button" className="stat" onClick={() => goToApplications("Offer")}>
            <span className="stat-icon" aria-hidden="true">🎉</span>
            <strong>{stats.offers}</strong><span>{stats.offers === 1 ? "Offer" : "Offers"}</span>
          </button>
          <button type="button" className="stat" onClick={() => { setSort("deadline"); goToApplications("All"); }}>
            <span className="stat-icon" aria-hidden="true">⏰</span>
            <strong>{stats.dueSoon}</strong>
            <span>Deadlines in 7 days{stats.overdue ? ` · ${stats.overdue} overdue` : ""}</span>
          </button>
        </div>

        {pendingSuggestions.length > 0 && (
          <section className="panel" aria-labelledby="pending-heading">
            <div className="panel-head">
              <div>
                <h2 id="pending-heading">✉️ {pendingSuggestions.length} suggested update{pendingSuggestions.length > 1 ? "s" : ""} from Gmail</h2>
                <p className="sub">Review them before anything changes.</p>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setView("gmail")}>Review now</button>
            </div>
            {pendingSuggestions.slice(0, 2).map(renderSuggestion)}
          </section>
        )}

        {pendingDiscovered.length > 0 && (
          <section className="panel" aria-labelledby="discovered-overview-heading">
            <div className="panel-head">
              <div>
                <h2 id="discovered-overview-heading">📥 {pendingDiscovered.length} application{pendingDiscovered.length > 1 ? "s" : ""} found in your inbox</h2>
                <p className="sub">From the past {lookbackDays} days — add the ones that are yours, no manual typing.</p>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setView("gmail")}>Review now</button>
            </div>
          </section>
        )}

        <section className="panel" aria-labelledby="pipeline-heading">
          <div className="panel-head">
            <div>
              <h2 id="pipeline-heading">Your pipeline</h2>
              <p className="sub">Tap a stage to see those applications.</p>
            </div>
          </div>
          {stats.total === 0 ? (
            <div className="empty">
              <span className="empty-icon" aria-hidden="true">🗺️</span>
              <h3>Your pipeline is empty</h3>
              <p>Connect Gmail and Oppfolio will find applications you've already made — or add your first job, internship, scholarship or fellowship by hand.</p>
              <button type="button" className="btn btn-primary" onClick={openAdd}>＋ Add application</button>
            </div>
          ) : (
            <>
              <div className="pipeline-bar" aria-hidden="true">
                {pipelineCounts.filter((p) => p.count > 0).map((p) => (
                  <button key={p.stage} type="button" tabIndex={-1}
                    className={`pipeline-seg seg-${p.stage}`}
                    style={{ flexGrow: p.count }}
                    onClick={() => goToApplications(p.stage)} />
                ))}
              </div>
              <div className="pipeline-stages">
                {pipelineCounts.map((p) => (
                  <button key={p.stage} type="button" className="pipeline-stage"
                    onClick={() => goToApplications(p.stage)}
                    aria-label={`${p.count} applications at ${p.stage} stage`}>
                    <span className={`dot seg-${p.stage}`} aria-hidden="true" />
                    <strong>{p.count}</strong>
                    <span>{p.stage}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>

        <div className="two-col">
          <section className="panel" aria-labelledby="deadlines-heading">
            <div className="panel-head">
              <div><h2 id="deadlines-heading">Upcoming deadlines</h2><p className="sub">Soonest first — never miss a closing date.</p></div>
            </div>
            {upcoming.length === 0 ? (
              <div className="empty">
                <span className="empty-icon" aria-hidden="true">🌤️</span>
                <h3>No deadlines on the horizon</h3>
                <p>Add a deadline to an application and it will appear here with urgency colours as it approaches.</p>
              </div>
            ) : (
              <div className="row-list">
                {upcoming.map((app) => {
                  const chip = deadlineChip(app.deadline);
                  return (
                    <button type="button" className="list-row" key={app.id} onClick={() => openEdit(app)}
                      aria-label={`Edit ${app.title} at ${app.organization}, deadline ${fmtDate(app.deadline)}`}>
                      <span className="avatar" style={avatarStyle(app.organization)} aria-hidden="true">{initials(app.organization)}</span>
                      <span className="grow">
                        <b>{app.title}</b>
                        <small>{app.organization} · {fmtDate(app.deadline)}</small>
                      </span>
                      {chip && <span className={chip.cls}>{chip.label}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel" aria-labelledby="recent-heading">
            <div className="panel-head">
              <div><h2 id="recent-heading">Recent activity</h2></div>
              <button type="button" className="link-btn" onClick={() => setView("activity")}>See all</button>
            </div>
            {renderActivityList(5)}
          </section>
        </div>
      </>
    );
  }

  function renderApplications() {
    return (
      <section aria-labelledby="applications-heading">
        <div className="toolbar">
          <div className="search-box">
            <span className="search-icon" aria-hidden="true">🔍</span>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, organisation, type…" aria-label="Search applications" />
          </div>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} aria-label="Filter by category">
            <option value="All">All types</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort applications">
            <option value="deadline">Sort: deadline</option>
            <option value="recent">Sort: recently added</option>
            <option value="status">Sort: pipeline stage</option>
            <option value="title">Sort: title A–Z</option>
          </select>
        </div>

        <div className="filter-chips" role="group" aria-label="Filter by status">
          {["All", ...STATUSES].map((s) => (
            <button key={s} type="button" className="filter-chip" aria-pressed={statusFilter === s}
              onClick={() => setStatusFilter(s)}>
              {s}{s !== "All" ? ` (${apps.filter((a) => a.status === s).length})` : ` (${apps.length})`}
            </button>
          ))}
        </div>

        <h2 id="applications-heading" className="small" style={{ color: "var(--muted)", margin: "4px 0 14px" }}>
          {visibleApps.length} of {apps.length} application{apps.length === 1 ? "" : "s"}
          {statusFilter !== "All" ? ` · ${statusFilter}` : ""}
          {categoryFilter !== "All" ? ` · ${categoryFilter}` : ""}
          {search.trim() ? ` · matching “${search.trim()}”` : ""}
        </h2>

        {rowsLoading && !demo ? (
          <div className="app-grid" aria-label="Loading applications">
            {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 190 }} />)}
          </div>
        ) : visibleApps.length === 0 ? (
          <div className="panel empty">
            <span className="empty-icon" aria-hidden="true">{apps.length === 0 ? "🚀" : "🔍"}</span>
            <h3>{apps.length === 0 ? "No applications yet" : "Nothing matches those filters"}</h3>
            <p>{apps.length === 0
              ? "Add your first opportunity — a job, internship, scholarship, fellowship or grant — and keep every deadline and next step in one place."
              : "Try a different search, or clear the status and type filters."}</p>
            {apps.length === 0 ? (
              <button type="button" className="btn btn-primary" onClick={openAdd}>＋ Add your first application</button>
            ) : (
              <button type="button" className="btn btn-secondary"
                onClick={() => { setSearch(""); setStatusFilter("All"); setCategoryFilter("All"); }}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className="app-grid">{visibleApps.map(renderAppCard)}</div>
        )}
      </section>
    );
  }

  function renderGmail() {
    return (
      <>
        <section className="gmail-hero" aria-labelledby="gmail-heading">
          <p className="eyebrow" style={{ color: "#c4b5fd" }}>{demo ? "Demo · Sample inbox" : "Gmail sync"}</p>
          <h2 id="gmail-heading">
            {gmailConnected ? "Gmail is connected" : "Let your inbox update your tracker"}
          </h2>
          <p>
            {gmailConnected
              ? <>Connected as <b>{gmailEmail || "your Google account"}</b>. Sync scans application email from the past {lookbackDays} days (read-only), finds applications you haven't added yet, and suggests status changes — {autoUpdate ? `high-confidence matches (${AUTO_UPDATE_THRESHOLD}%+) apply automatically, the rest ask you first.` : "you approve everything before it happens."}</>
              : "Connect Gmail and Oppfolio will find the applications you've already made — no manual adding — plus spot interview invites, assessments, offers and rejections. By default, nothing is added or changed until you approve it."}
          </p>
          {gmailConnected ? (
            <div className="connected-line">
              <span className="live-dot" aria-hidden="true" />
              <span className="small" style={{ fontWeight: 700 }}>
                Read-only{lastSync ? ` · Last synced ${lastSync}` : " · Not synced yet"}
              </span>
              <button type="button" className="btn btn-white" onClick={() => void syncGmail()} disabled={scanning}>
                {scanning ? <><span className="spinner dark" aria-hidden="true" /> Scanning inbox…</> : "🔄 Sync now"}
              </button>
              <button type="button" className="btn btn-outline-white" onClick={() => void disconnectGmail()} disabled={scanning}>
                Disconnect
              </button>
              <label className="lookback-label" htmlFor="lookback-select">Scan past</label>
              <select id="lookback-select" className="lookback-select" value={lookbackDays}
                aria-label="How many days back Gmail sync scans"
                onChange={(e) => changeLookback(Number(e.target.value) as 15 | 30 | 90)}>
                <option value={15}>15 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
              </select>
            </div>
          ) : (
            <div className="connected-line">
              <button type="button" className="btn btn-white" onClick={connectGmail}>
                ✉️ Connect Gmail{demo ? " (demo)" : ""}
              </button>
              {!demo && gmailAvailable === false && (
                <span className="small" style={{ fontWeight: 600 }}>
                  Not available in this build yet — <button type="button" className="link-btn" style={{ color: "#fff", textDecoration: "underline" }} onClick={enterDemo}>preview it in demo mode</button>
                </span>
              )}
            </div>
          )}
          {scanning && (
            <div>
              <div className="scan-progress" role="progressbar" aria-label="Scanning your inbox"><div /></div>
              <p className="small" style={{ margin: 0, color: "rgba(255,255,255,.85)" }}>
                Reading recent email metadata and matching it to your applications…
              </p>
            </div>
          )}
        </section>

        {renderDiscoveredPanel()}
        {renderSuggestionsPanel()}

        <section className="panel" aria-labelledby="consent-heading">
          <div className="panel-head">
            <div>
              <h2 id="consent-heading">What you're agreeing to</h2>
              <p className="sub">Plain English, before you connect anything.</p>
            </div>
          </div>
          <div className="consent-grid">
            <div className="consent-item">
              <span className="c-icon" aria-hidden="true">👀</span>
              <b>Read-only access</b>
              <span>We can read email to spot application updates. We can never send, delete or modify your mail.</span>
            </div>
            <div className="consent-item">
              <span className="c-icon" aria-hidden="true">🏷️</span>
              <b>Metadata first</b>
              <span>Matching uses sender, subject and short snippets. Full message bodies aren't stored.</span>
            </div>
            <div className="consent-item">
              <span className="c-icon" aria-hidden="true">✋</span>
              <b>You approve changes</b>
              <span>Ask-first is the default. Auto-update is optional, off by default, and only for {AUTO_UPDATE_THRESHOLD}%+ confidence.</span>
            </div>
            <div className="consent-item">
              <span className="c-icon" aria-hidden="true">🔌</span>
              <b>Disconnect anytime</b>
              <span>One tap here, or revoke in your Google Account. Disconnecting stops all future reading immediately.</span>
            </div>
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>
            Full detail in the <a href="/privacy" style={{ color: "var(--accent-2)", fontWeight: 700 }}>privacy notice</a>.
            {demo && " In demo mode no real inbox is touched — the emails below are samples."}
          </p>
        </section>

        <section className="panel" aria-labelledby="auto-heading">
          <div className="setting-row" style={{ paddingTop: 0 }}>
            <div className="grow">
              <b id="auto-heading">🤖 Auto-update high-confidence matches</b>
              <p>
                When on, suggestions at {AUTO_UPDATE_THRESHOLD}% confidence or higher are applied during sync and logged in Activity.
                Anything less certain still waits for your approval. Off by default — ask-first is the safe default.
              </p>
            </div>
            <span className="toggle">
              <input type="checkbox" checked={autoUpdate} aria-labelledby="auto-heading"
                onChange={(e) => toggleAutoUpdate(e.target.checked)} />
              <span className="track" aria-hidden="true" />
            </span>
          </div>
        </section>

        {demo && emails.length > 0 && (
          <section className="panel" aria-labelledby="sample-inbox-heading">
            <div className="panel-head">
              <div>
                <h2 id="sample-inbox-heading">Sample inbox scan</h2>
                <p className="sub">What the demo sync read. Non-recruiting mail is ignored.</p>
              </div>
              <span className="chip demo">DEMO</span>
            </div>
            <div className="row-list">
              {emails.map((mail) => (
                <div className="list-row" key={mail.id}>
                  <span className="activity-dot" aria-hidden="true">{mail.matched ? "✉️" : "🗂️"}</span>
                  <div className="grow">
                    <b>{mail.subject}</b>
                    <small>{mail.sender} · {mail.when} — {mail.snippet}</small>
                  </div>
                  <span className={mail.matched ? "chip ok" : "chip"}>{mail.matched ? "Matched" : "Ignored"}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </>
    );
  }

  function renderActivity() {
    return (
      <section className="panel" aria-labelledby="activity-heading">
        <div className="panel-head">
          <div>
            <h2 id="activity-heading">Activity timeline</h2>
            <p className="sub">Every move, approval and sync — so you can see exactly what changed and why.</p>
          </div>
          {demo && <span className="chip demo">DEMO</span>}
        </div>
        {renderActivityList()}
      </section>
    );
  }

  function renderSettings() {
    return (
      <div className="stack">
        <section className="panel" aria-labelledby="settings-heading">
          <div className="panel-head"><h2 id="settings-heading">Preferences</h2></div>
          <div className="setting-row" style={{ paddingTop: 0 }}>
            <div className="grow">
              <b>{theme === "dark" ? "🌙 Dark mode" : "☀️ Light mode"}</b>
              <p>Easy on the eyes, day or night. Your choice is remembered on this device.</p>
            </div>
            <span className="toggle">
              <input type="checkbox" checked={theme === "dark"} aria-label="Dark mode" onChange={toggleTheme} />
              <span className="track" aria-hidden="true" />
            </span>
          </div>
          <div className="setting-row">
            <div className="grow">
              <b>🤖 Auto-update from Gmail</b>
              <p>Apply {AUTO_UPDATE_THRESHOLD}%+ confidence suggestions during sync. Off = ask-first for everything (recommended).</p>
            </div>
            <span className="toggle">
              <input type="checkbox" checked={autoUpdate} aria-label="Auto-update high-confidence Gmail suggestions"
                onChange={(e) => toggleAutoUpdate(e.target.checked)} />
              <span className="track" aria-hidden="true" />
            </span>
          </div>
          <div className="setting-row">
            <div className="grow">
              <b>✉️ Gmail connection</b>
              <p>{gmailConnected
                ? `Connected as ${gmailEmail || "your Google account"} (read-only).${lastSync ? ` Last synced ${lastSync}.` : ""}`
                : demo ? "Not connected. Connect the sample inbox from the Gmail tab." : "Not connected. Connect from the Gmail tab to get suggested updates."}</p>
            </div>
            {gmailConnected
              ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => void disconnectGmail()}>Disconnect</button>
              : <button type="button" className="btn btn-secondary btn-sm" onClick={() => setView("gmail")}>Set up</button>}
          </div>
        </section>

        <section className="panel" aria-labelledby="data-heading">
          <div className="panel-head">
            <div>
              <h2 id="data-heading">Your data</h2>
              <p className="sub">{demo
                ? "You're in demo mode — this data lives only in your browser tab and is never saved."
                : "Export everything we hold about your applications, any time."}</p>
            </div>
          </div>
          <div style={{ display: "flex", gap: 11, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-secondary" onClick={() => void exportData()}>⬇ Export my data (JSON)</button>
            <a className="btn btn-ghost" href="/privacy">Read the privacy notice</a>
            {!demo && signedIn && (
              <button type="button" className="btn btn-secondary" onClick={enterDemo}>👀 Preview demo mode</button>
            )}
            {demo && (
              <button type="button" className="btn btn-primary" onClick={exitDemo}>
                {signedIn ? "← Back to my real workspace" : "Create a free account"}
              </button>
            )}
          </div>
        </section>

        <section className="panel" aria-labelledby="security-heading">
          <div className="panel-head">
            <div>
              <h2 id="security-heading">Account security</h2>
              <p className="sub">Two-factor authentication adds a code from your authenticator app at sign-in.</p>
            </div>
          </div>
          {demo ? (
            <p className="small muted">Two-factor setup is available on your real account (not in demo mode).</p>
          ) : mfaEnrolled ? (
            <p>✅ Two-factor authentication is <b>on</b> for this account.</p>
          ) : mfaQr ? (
            <div className="stack">
              <p>Scan this QR code with your authenticator app, then enter the 6-digit code:</p>
              {/* Supabase returns the QR as an SVG data URI */}
              <img src={mfaQr} alt="Two-factor setup QR code" width={180} height={180} />
              {mfaSecret && <p className="small muted">Or enter this secret manually: <code>{mfaSecret}</code></p>}
              <label className="field">
                6-digit code
                <input inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                  value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} placeholder="123456" />
              </label>
              <div>
                <button type="button" className="btn btn-primary" onClick={() => void verifyMfaEnrol()}>Verify and turn on</button>
              </div>
            </div>
          ) : (
            <div>
              <p className="small muted">
                {mfaEnrolled === null
                  ? "We couldn't check your two-factor status right now."
                  : "Two-factor authentication is off. We strongly recommend turning it on, especially with Gmail connected."}
              </p>
              <button type="button" className="btn btn-secondary" onClick={() => void startMfaEnrol()}>
                Set up two-factor authentication
              </button>
            </div>
          )}
        </section>

        <section className="panel" aria-labelledby="danger-heading">
          <div className="panel-head">
            <div>
              <h2 id="danger-heading">Delete account</h2>
              <p className="sub">
                Permanently deletes your account, applications, Gmail connection (revoked at Google),
                email metadata and activity. This cannot be undone. Export your data first if you want a copy.
              </p>
            </div>
          </div>
          {demo ? (
            <p className="small muted">Demo mode has no account to delete.</p>
          ) : (
            <div className="stack">
              <label className="field">
                Type DELETE to confirm
                <input value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)}
                  placeholder="DELETE" autoComplete="off" />
              </label>
              <label className="field">
                Re-enter your password
                <input type="password" value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  autoComplete="current-password" placeholder="Your password" />
              </label>
              <div>
                <button type="button" className="btn btn-secondary" disabled={deleting}
                  onClick={() => void deleteMyAccount()}>
                  {deleting ? "Deleting…" : "🗑️ Permanently delete my account"}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    );
  }

  const VIEW_TITLES: Record<View, { title: string; sub: string }> = {
    overview: { title: "Overview", sub: demo ? "A sample workspace — explore freely, nothing is saved." : "Every opportunity you're chasing, at a glance." },
    applications: { title: "Applications", sub: "Search, filter and move each opportunity through your pipeline." },
    gmail: { title: "Gmail sync", sub: "Suggested updates from recruiting email — approved by you." },
    activity: { title: "Activity", sub: "Your application journey, step by step." },
    settings: { title: "Settings", sub: "Preferences, Gmail connection and your data." },
  };

  /* ------------------------------------------------------------ landing */

  if (authLoading) {
    return (
      <main className="center-screen">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element -- local SVG logo; next/image optimizer does not process SVG by default */}
          <img src="/logo.svg" alt="" width={64} height={64} className="logo" style={{ margin: "0 auto 18px", width: 64, height: 64 }} />
          <p className="muted">Loading Oppfolio…</p>
          <div className="skeleton" style={{ width: 220, height: 12, margin: "14px auto 0" }} aria-hidden="true" />
        </div>
      </main>
    );
  }

  if ((!signedIn || recovery) && !demo) {
    return (
      <main className="landing">
        <div className="landing-inner">
          <nav className="landing-nav" aria-label="Main">
            <span className="brand">
              {/* eslint-disable-next-line @next/next/no-img-element -- local SVG logo */}
              <img src="/logo.svg" alt="" width={36} height={36} className="logo mini" />
              <span>Oppfolio<small>OPPORTUNITY PORTFOLIO</small></span>
            </span>
            <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <a className="btn btn-ghost btn-sm" href="/privacy">Privacy</a>
              {themeButton}
            </span>
          </nav>

          <div className="landing-grid">
            <section className="hero">
              <p className="eyebrow">Jobs · Internships · Scholarships · Fellowships</p>
              <h1>Every opportunity, <span className="grad">moving.</span></h1>
              <p className="lede">
                Stop tracking applications in scattered spreadsheets and forgotten email threads.
                Oppfolio keeps your pipeline, deadlines and next steps in one place — and with
                optional read-only Gmail sync, interview invites and offers update your tracker for you.
              </p>
              <div className="hero-ctas">
                <button type="button" className="btn btn-primary" onClick={enterDemo}>▶ Try the live demo</button>
                <a className="btn btn-secondary" href="#auth">Create free account</a>
              </div>
              <ul className="feature-list">
                <li>
                  <span className="feature-icon" aria-hidden="true">✉️</span>
                  <span><b>Gmail suggests, you decide</b>
                  <span>Recruiting emails become suggested status updates with a confidence score. Approve or reject — nothing changes behind your back.</span></span>
                </li>
                <li>
                  <span className="feature-icon" aria-hidden="true">⏰</span>
                  <span><b>Deadlines that shout before they bite</b>
                  <span>Urgency colours as closing dates approach, so a scholarship deadline never sneaks past you.</span></span>
                </li>
                <li>
                  <span className="feature-icon" aria-hidden="true">🔒</span>
                  <span><b>Private by design</b>
                  <span>Read-only Gmail access, metadata-first matching, disconnect anytime, export your data whenever you like.</span></span>
                </li>
              </ul>
            </section>

            <section className="authcard" id="auth" aria-labelledby="auth-heading">
              <h2 id="auth-heading">
                {recovery ? "Set a new password"
                  : authMode === "reset" ? "Reset your password"
                  : authMode === "signup" ? "Create your workspace" : "Welcome back"}
              </h2>
              <p className="muted small" style={{ margin: 0 }}>
                {recovery ? "Choose a new password for your Oppfolio account."
                  : authMode === "reset" ? "Enter your account email and we'll send you a reset link."
                  : authMode === "signup" ? "Free to start. Your applications stay private to your account."
                  : "Sign in to pick up your pipeline where you left it."}
              </p>
              {!recovery && authMode !== "reset" && (
                <div className="auth-tabs" role="tablist" aria-label="Sign in or create account">
                  <button type="button" role="tab" aria-selected={authMode === "signup"} onClick={() => setAuthMode("signup")}>Create account</button>
                  <button type="button" role="tab" aria-selected={authMode === "signin"} onClick={() => setAuthMode("signin")}>Sign in</button>
                </div>
              )}
              {noticeBar}
              {!db && (
                <p className="notice" style={{ marginBottom: 16 }}>
                  <span aria-hidden="true">ℹ️</span>
                  <span>Account sign-in isn't configured in this build yet. The demo below shows the full experience.</span>
                </p>
              )}
              {resetExpired && authMode === "reset" && !recovery && (
                <p className="notice" role="alert" style={{ marginBottom: 16 }}>
                  <span aria-hidden="true">⚠️</span>
                  <span>{RESET_EXPIRED_MESSAGE}</span>
                </p>
              )}
              {recovery ? (
                <form className="auth-form" onSubmit={(e) => void handleSetNewPassword(e)}>
                  <label className="field">
                    New password
                    <input type="password" required minLength={10} autoComplete="new-password"
                      placeholder="10+ characters, upper, lower, number"
                      value={password} onChange={(e) => setPassword(e.target.value)} />
                  </label>
                  <label className="field">
                    Confirm new password
                    <input type="password" required minLength={10} autoComplete="new-password"
                      placeholder="Repeat your new password"
                      value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
                  </label>
                  <button type="submit" className="btn btn-primary btn-block" disabled={authBusy || !db} style={{ padding: 14 }}>
                    {authBusy ? <><span className="spinner" aria-hidden="true" /> One moment…</> : "Set new password"}
                  </button>
                </form>
              ) : authMode === "reset" ? (
                <form className="auth-form" onSubmit={(e) => void handleResetRequest(e)}>
                  <label className="field">
                    Email address
                    <input type="email" required autoComplete="email" placeholder="you@example.com"
                      value={email} onChange={(e) => setEmail(e.target.value)} />
                  </label>
                  <button type="submit" className="btn btn-primary btn-block" disabled={authBusy || !db} style={{ padding: 14 }}>
                    {authBusy ? <><span className="spinner" aria-hidden="true" /> One moment…</> : "Send reset link"}
                  </button>
                  <button type="button" className="link-btn" onClick={() => { setAuthMode("signin"); setResetExpired(false); }}>
                    ← Back to sign in
                  </button>
                </form>
              ) : (
                <form className="auth-form" onSubmit={(e) => void handleAuth(e)}>
                  <label className="field">
                    Email address
                    <input type="email" required autoComplete="email" placeholder="you@example.com"
                      value={email} onChange={(e) => setEmail(e.target.value)} />
                  </label>
                  <label className="field">
                    Password
                    <input type="password" required minLength={authMode === "signup" ? 10 : 1}
                      autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                      placeholder={authMode === "signup" ? "10+ characters, upper, lower, number" : "Your password"}
                      value={password} onChange={(e) => setPassword(e.target.value)} />
                  </label>
                  {authMode === "signin" && (
                    <button type="button" className="link-btn" style={{ justifySelf: "end" }}
                      onClick={() => { setAuthMode("reset"); setNotice(null); }}>
                      Forgot password?
                    </button>
                  )}
                  <button type="submit" className="btn btn-primary btn-block" disabled={authBusy || !db} style={{ padding: 14 }}>
                    {authBusy ? <><span className="spinner" aria-hidden="true" /> One moment…</>
                      : authMode === "signup" ? "Create account" : "Sign in"}
                  </button>
                </form>
              )}
              <div className="auth-divider" aria-hidden="true">OR</div>
              <button type="button" className="btn btn-secondary btn-block" onClick={enterDemo} style={{ padding: 14 }}>
                ▶ Explore the demo — no account needed
              </button>
              <p className="auth-fineprint">
                Demo mode uses sample data that never leaves your browser. We never ask for your
                email-provider password; Gmail connection (optional) uses Google's own consent screen,
                read-only. See the <a href="/privacy">privacy notice</a>.
              </p>
            </section>
          </div>

          <footer className="footer">
            Oppfolio · Every opportunity. One portfolio. · <a href="/privacy">Privacy notice (draft)</a>
          </footer>
        </div>
      </main>
    );
  }

  /* -------------------------------------------------------------- shell */

  return (
    <div className="shell">
      <aside className="sidebar">
        <span className="brand">
          {/* eslint-disable-next-line @next/next/no-img-element -- local SVG logo */}
          <img src="/logo.svg" alt="" width={36} height={36} className="logo mini" />
          <span>Oppfolio<small>OPPORTUNITY PORTFOLIO</small></span>
        </span>
        <p className="nav-label">WORKSPACE</p>
        <nav aria-label="Workspace">
          {NAV.map((item) => (
            <button key={item.view} type="button"
              className={`nav-item ${view === item.view ? "active" : ""}`}
              aria-current={view === item.view ? "page" : undefined}
              onClick={() => setView(item.view)}>
              <span className="nav-icon" aria-hidden="true">{item.icon}</span>
              {item.label}
              {item.view === "gmail" && pendingSuggestions.length > 0 && (
                <span className="nav-badge" aria-label={`${pendingSuggestions.length} pending suggestions`}>{pendingSuggestions.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          {demo && <span className="chip demo" style={{ justifyContent: "center", padding: "8px" }}>DEMO MODE — SAMPLE DATA</span>}
          <div className="account-box">
            <span>{demo ? <><b>Demo workspace</b><br />Nothing here is saved.</> : <><b>Signed in</b><br />{session?.user.email}</>}</span>
            <button type="button" className="btn btn-secondary btn-sm btn-block" onClick={() => void signOut()}>
              {demo ? (signedIn ? "Exit demo" : "Exit demo · sign up") : "Sign out"}
            </button>
          </div>
        </div>
      </aside>

      <main className="content">
        <div className="mobile-topbar">
          <span className="brand">
            {/* eslint-disable-next-line @next/next/no-img-element -- local SVG logo */}
            <img src="/logo.svg" alt="" width={36} height={36} className="logo mini" />
            <span>Oppfolio</span>
          </span>
          {themeButton}
        </div>

        {demo && (
          <div className="demo-banner" role="note">
            <span className="chip demo">DEMO</span>
            <span><b>You're exploring sample data.</b> Changes live only in this tab — they never touch a real account.</span>
            <span className="spacer" />
            <button type="button" className="btn btn-primary btn-sm" onClick={exitDemo}>
              {signedIn ? "Back to my workspace" : "Create free account"}
            </button>
          </div>
        )}

        <header className="page-head">
          <div>
            <p className="eyebrow">{demo ? "Demo workspace" : "Personal workspace"}</p>
            <h1>{VIEW_TITLES[view].title}</h1>
            <p className="sub">{VIEW_TITLES[view].sub}</p>
          </div>
          <div className="head-actions">
            <span className="hide-mobile">{themeButton}</span>
            {(view === "overview" || view === "applications") && (
              <button type="button" className="btn btn-primary" onClick={openAdd}>＋ Add application</button>
            )}
          </div>
        </header>

        {noticeBar}

        {view === "overview" && renderOverview()}
        {view === "applications" && renderApplications()}
        {view === "gmail" && renderGmail()}
        {view === "activity" && renderActivity()}
        {view === "settings" && renderSettings()}

        <footer className="footer">
          Oppfolio{demo ? " · Demo mode" : ""} · <a href="/privacy">Privacy notice</a> · Gmail access is read-only and optional
        </footer>
      </main>

      <nav className="bottom-nav" aria-label="Workspace">
        {NAV.map((item) => (
          <button key={item.view} type="button"
            className={view === item.view ? "active" : ""}
            aria-current={view === item.view ? "page" : undefined}
            onClick={() => setView(item.view)}>
            <span className="nav-icon" aria-hidden="true">{item.icon}</span>
            {item.label.replace(" sync", "")}
            {item.view === "gmail" && pendingSuggestions.length > 0 && (
              <span className="nav-badge">{pendingSuggestions.length}</span>
            )}
          </button>
        ))}
      </nav>

      {modal && (
        <div className="modal-backdrop" role="presentation"
          onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}>
          <div className="modal" role="dialog" aria-modal="true"
            aria-labelledby="modal-heading"
            onKeyDown={(e) => { if (e.key === "Escape") setModal(null); }}>
            <div className="modal-head">
              <div>
                <h2 id="modal-heading">{modal.mode === "add" ? "Add an opportunity" : "Edit application"}</h2>
                <p>{demo ? "Demo only — this won't be saved to an account." : "Keep the next step small and specific."}</p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setModal(null)} aria-label="Close">✕</button>
            </div>
            <form onSubmit={(e) => void saveApp(e)} noValidate>
              <div className="form-grid">
                <label className="field full">
                  Title *
                  <input autoFocus maxLength={120} placeholder="e.g. AI Engineering Intern"
                    value={form.title} aria-invalid={Boolean(formErrors.title)}
                    onChange={(e) => setForm({ ...form, title: e.target.value })} />
                  {formErrors.title && <span className="field-error" role="alert">{formErrors.title}</span>}
                </label>
                <label className="field full">
                  Organisation *
                  <input maxLength={120} placeholder="e.g. NovaMind AI"
                    value={form.organization} aria-invalid={Boolean(formErrors.organization)}
                    onChange={(e) => setForm({ ...form, organization: e.target.value })} />
                  {formErrors.organization && <span className="field-error" role="alert">{formErrors.organization}</span>}
                </label>
                <label className="field">
                  Type
                  <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_ICON[c]} {c}</option>)}
                  </select>
                </label>
                <label className="field">
                  Status
                  <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
                <label className="field">
                  Deadline
                  <input type="date" value={form.deadline} aria-invalid={Boolean(formErrors.deadline)}
                    onChange={(e) => setForm({ ...form, deadline: e.target.value })} />
                  {formErrors.deadline
                    ? <span className="field-error" role="alert">{formErrors.deadline}</span>
                    : <span className="hint">Optional — but urgency colours need a date.</span>}
                </label>
                <label className="field">
                  Next action
                  <input maxLength={240} placeholder="e.g. Upload transcript"
                    value={form.next_action} aria-invalid={Boolean(formErrors.next_action)}
                    onChange={(e) => setForm({ ...form, next_action: e.target.value })} />
                  {formErrors.next_action && <span className="field-error" role="alert">{formErrors.next_action}</span>}
                </label>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? <><span className="spinner" aria-hidden="true" /> Saving…</>
                    : modal.mode === "add" ? "Add application" : "Save changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
