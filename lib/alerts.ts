// Sentry alerts. Messages only: no default integrations, no tracing, no breadcrumbs, because request headers carry
// the access token and logs can carry commenter data.
import * as Sentry from "@sentry/node";

let started = false;

/** Logs, and sends to Sentry if SENTRY_DSN is set. Waits for delivery (serverless stops early). Never throws. */
export async function alert(level: "warning" | "critical", message: string, extra?: Record<string, unknown>) {
  (level === "critical" ? console.error : console.warn)(`[${level}] ${message}`, extra ?? "");
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  try {
    if (!started) {
      Sentry.initWithoutDefaultIntegrations({ dsn, environment: process.env.VERCEL_ENV, maxBreadcrumbs: 0 });
      started = true;
    }
    // Sentry's highest level is "fatal"; the tag lets an alert rule match "critical".
    Sentry.captureMessage(message, { level: level === "critical" ? "fatal" : "warning", tags: { severity: level }, extra });
    await Sentry.flush(2000);
  } catch (e) {
    console.error("Sentry alert failed:", e);
  }
}
