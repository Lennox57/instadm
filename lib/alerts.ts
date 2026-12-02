// Sentry alerts. Messages and Meta refusals only: no default integrations, no tracing, no breadcrumbs, because Meta
// URLs carry the access token and logs can carry commenter data. Everything sent goes through scrub() first.
import * as Sentry from "@sentry/node";

// ─── Token masking ───────────────────────────────────────────────────────
// Meta refuses `Authorization: Bearer` for Facebook Login for Business Page tokens ("Provide valid app ID"), so the
// token has to travel in the query string (lib/ig.ts). Masking it everywhere a URL can be logged or sent is the
// defense in depth that makes up for it.
export const MASKED = "***MASKED***";

/**
 * Removes the value of every access_token from a URL, or from any text holding one: query parameter, URL-encoded
 * (a `next` paging link inside another URL) or JSON field (`"access_token": "..."`, as /me/accounts returns).
 */
export const maskToken = (text: string) =>
  text
    .replace(/(access_token=)[^&\s"'<>#:,;)]+/gi, `$1${MASKED}`)
    .replace(/(access_token%3D)(?:(?!%26)[^&\s"'<>#])+/gi, `$1${MASKED}`)
    .replace(/("access_token"\s*:\s*")[^"]*/gi, `$1${MASKED}`);

// ─── Scrubber ────────────────────────────────────────────────────────────
const SECRET_ENVS = ["IG_ACCESS_TOKEN", "APP_SECRET", "META_APP_SECRET", "ADMIN_SECRET"];
const FILTERED = "[Filtered]";
const extraSecrets = new Set<string>();

/** Secrets that are not env vars but must never reach Sentry either, e.g. the Page token resolved from IG_ACCESS_TOKEN. */
export function registerSecret(secret: string | undefined) {
  if (secret) extraSecrets.add(secret);
}

function scrubString(s: string) {
  // Whatever the value, a token in a URL or an Authorization header is dropped...
  s = maskToken(s).replace(/(Bearer\s+)[^\s"',]+/gi, `$1${FILTERED}`);
  // ...and the known secrets anywhere else.
  const secrets = [...SECRET_ENVS.map((k) => process.env[k]), ...extraSecrets].filter((x): x is string => !!x && x.length >= 4);
  for (const secret of secrets) {
    s = s.split(secret).join(FILTERED);
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) s = s.split(encoded).join(FILTERED);
  }
  return s;
}

/** Deep copy of `value` with every secret removed from its strings (URLs, headers, bodies, messages, stack traces). */
export function scrub<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (typeof value === "string") return scrubString(value) as T;
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const v of value) out.push(scrub(v, seen));
    return out as T;
  }
  if (value instanceof Error) {
    const out = new Error(scrubString(value.message));
    seen.set(value, out);
    out.name = value.name;
    out.stack = value.stack && scrubString(value.stack);
    return out as T;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [k, v] of Object.entries(value)) out[k] = /^(authorization|cookie|x-admin-secret)$/i.test(k) ? FILTERED : scrub(v, seen);
  return out as T;
}

// ─── Sentry ──────────────────────────────────────────────────────────────
let started = false;
function sentry() {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return false;
  if (!started) {
    Sentry.initWithoutDefaultIntegrations({
      dsn,
      environment: process.env.VERCEL_ENV,
      maxBreadcrumbs: 0,
      // Second net, over the whole event (message, exception, request.url, contexts, extra, breadcrumbs): what we pass
      // in is already scrubbed, but a URL Sentry picks up by itself must not carry the token either.
      beforeSend: (event) => scrub(event),
      beforeBreadcrumb: (breadcrumb) => scrub(breadcrumb),
    });
    started = true;
  }
  return true;
}

/** Logs, and sends to Sentry if SENTRY_DSN is set. Waits for delivery (serverless stops early). Never throws. */
export async function alert(level: "warning" | "critical", message: string, extra?: Record<string, unknown>) {
  message = scrub(message);
  extra = scrub(extra);
  (level === "critical" ? console.error : console.warn)(`[${level}] ${message}`, extra ?? "");
  try {
    if (!sentry()) return;
    // Sentry's highest level is "fatal"; the tag lets an alert rule match "critical".
    Sentry.captureMessage(message, { level: level === "critical" ? "fatal" : "warning", tags: { severity: level }, extra });
    await Sentry.flush(2000);
  } catch (e) {
    console.error("Sentry alert failed:", e);
  }
}

export type MetaContext = {
  status: number;
  endpoint: string;
  comment_id?: string;
  recipient_id_partial?: string;
  meta_error_code?: number;
  meta_error_message?: string;
  meta_error_type?: string;
  trace_id?: string;
  /** Usage Meta reported on the failed response itself (x-app-usage / x-business-use-case-usage), in %. */
  app_call_count?: number;
  buc_call_count?: number;
  /** The higher of the two: how close to the limit we were when it failed. */
  call_count_at_time?: number;
  /** Minutes, from x-business-use-case-usage. */
  estimated_time_to_regain_access?: number;
};

// Meta errors that each get their own Sentry category (and issue): the rate limits that pause sending and the
// permission error. Everything else is "other", grouped by status, endpoint and code as before.
export const META_ERROR_CATEGORIES = {
  4: "rate_limit_app", // (#4) application request limit reached
  10: "permission_denied", // (#10) permission denied / not allowed for this user
  80004: "rate_limit_business_use_case", // (#80004) too many calls for the business use case
} as const;
export type MetaErrorCategory = (typeof META_ERROR_CATEGORIES)[keyof typeof META_ERROR_CATEGORIES] | "other";
export const metaErrorCategory = (code?: number): MetaErrorCategory =>
  (code !== undefined && META_ERROR_CATEGORIES[code as keyof typeof META_ERROR_CATEGORIES]) || "other";

const tag = (n?: number) => (n === undefined ? "unknown" : String(n));

/**
 * A refusal from Meta (send or read) as a Sentry exception, with its context and Meta's full error body. (#4), (#10)
 * and (#80004) are distinct categories (tag meta_error_category, one issue each). Tags error_code,
 * call_count_at_time and estimated_time_to_regain_access on every one. Never throws.
 */
export async function captureMetaError(kind: "send" | "read", error: Error, context: MetaContext, body: unknown) {
  const safe = { error: scrub(error), context: scrub(context), body: scrub(body) };
  const category = metaErrorCategory(context.meta_error_code);
  console.warn(`[meta ${kind}${category === "other" ? "" : ` ${category}`}] ${safe.error.message}`, safe.context);
  try {
    if (!sentry()) return;
    Sentry.captureException(safe.error, {
      level: category === "other" ? "error" : "warning",
      tags: {
        meta_kind: kind,
        meta_status: String(context.status),
        meta_error_category: category,
        error_code: tag(context.meta_error_code),
        call_count_at_time: tag(context.call_count_at_time),
        estimated_time_to_regain_access: tag(context.estimated_time_to_regain_access),
      },
      contexts: { meta: safe.context },
      extra: { meta_body: safe.body },
      fingerprint:
        category === "other"
          ? ["meta", kind, String(context.status), context.endpoint, String(context.meta_error_code ?? "")]
          : ["meta", category],
    });
    await Sentry.flush(2000);
  } catch (e) {
    console.error("Sentry capture failed:", e);
  }
}
