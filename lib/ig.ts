// Instagram API with Facebook Login: graph.facebook.com + a Page access token for the Page linked to the IG account.
// With a Page token, /me is the Page; DMs and webhook subscriptions go through it.
// IG_ACCESS_TOKEN may be either that Page token or a user token (Facebook Login for Business). For a user token
// we look up /me/accounts and swap in the token of the first Page that has a linked Instagram account.
import { createHash } from "node:crypto";
import { maskToken, registerSecret, scrub } from "./alerts";
import { guardedRead, guardedSend, MetaError, observeMetaResponse, type MetaRequest } from "./guard";
import { parseAppUsage, parseBucUsage } from "./hardened";
import { clearCachedPageToken, getCachedPageToken, setCachedPageToken } from "./store";

const GRAPH = "https://graph.facebook.com/v27.0";
const timing = !!process.env.DEBUG_TIMING;

/**
 * Fetch failed in transit. Same message as fetch's error, token masked, and the first error code found in its `cause`
 * chain (ECONNRESET...) for the retry. The original error is dropped: its cause can carry the URL, token included.
 */
export class MetaNetworkError extends Error {
  readonly code?: string;
  constructor(e: unknown) {
    const parts: string[] = [];
    let code: string | undefined;
    for (let c = e, depth = 0; c && typeof c === "object" && depth < 5; c = (c as { cause?: unknown }).cause, depth++) {
      if (c instanceof Error) parts.push(c.message);
      code ??= typeof (c as { code?: unknown }).code === "string" ? (c as { code: string }).code : undefined;
    }
    super(maskToken(parts.join(": ") || String(e)));
    this.name = "MetaNetworkError";
    this.code = code;
  }
}

// The token travels in the query string: Meta refuses `Authorization: Bearer` for Facebook Login for Business Page
// tokens. So the URL is never logged, and every error built here has the token masked (lib/alerts.ts, maskToken):
// these errors reach the console, Sentry and the dashboard (Reconnect).
async function rawCall<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const sep = path.includes("?") ? "&" : "?";
  const t = performance.now();
  let res: Response;
  try {
    res = await fetch(`${GRAPH}${path}${sep}access_token=${encodeURIComponent(token)}`, init);
  } catch (e) {
    throw new MetaNetworkError(e);
  }
  // DEBUG_TIMING: method, path without its query, status and time only.
  if (timing) console.log(`[meta] ${init?.method ?? "GET"} ${maskToken(path.split("?")[0])} ${res.status} ${Math.round(performance.now() - t)}ms`);
  const body = await res.json().catch(() => ({}));
  // Usage headers and rate-limit errors drive the pauses (lib/guard.ts); every response counts toward the hourly cap.
  await observeMetaResponse(res.headers, typeof body.error?.code === "number" ? body.error.code : undefined);
  if (!res.ok || body.error) {
    const error = scrub(body.error ?? body); // Meta may echo the request URL back
    throw new MetaError(res.status, `Instagram API ${res.status}: ${JSON.stringify(error)}`, error, describe(path, init, res));
  }
  return body as T;
}

/** The ids a failed call was about, for Sentry: the comment and recipient of a message, the comment of a reply. */
function describe(path: string, init: RequestInit | undefined, res: Response): MetaRequest {
  const endpoint = maskToken(path.split("?")[0]);
  let recipient: { id?: string; comment_id?: string } | undefined;
  try {
    recipient = typeof init?.body === "string" ? JSON.parse(init.body).recipient : undefined;
  } catch {}
  return {
    endpoint,
    commentId: recipient?.comment_id ?? endpoint.match(/^\/(\d+)\/replies$/)?.[1],
    recipientId: recipient?.id,
    traceId: res.headers.get("x-fb-trace-id") ?? undefined,
    appUsage: parseAppUsage(res.headers.get("x-app-usage")),
    bucUsage: parseBucUsage(res.headers.get("x-business-use-case-usage")),
  };
}

type PageAccount = { id: string; name: string; access_token?: string; instagram_business_account?: { id: string; username?: string } };

async function resolvePageToken(envToken: string): Promise<string> {
  try {
    const r = await rawCall<{ data?: PageAccount[] }>(
      "/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}",
      envToken,
    );
    const page = r.data?.find((p) => p.instagram_business_account && p.access_token);
    if (page?.access_token) return page.access_token;
  } catch {
    // A Page token has no /me/accounts edge: it is already the token we need.
  }
  return envToken;
}

// Resolving the Page token costs a Meta call, so it is kept in memory and in Redis (shared by every serverless
// instance, so cold starts skip it too). Tied to a hash of IG_ACCESS_TOKEN: changing the env var re-resolves.
const PAGE_TOKEN_TTL = 30 * 24 * 60 * 60;
let cached: { env: string; page: Promise<string> } | undefined;
function token(): Promise<string> {
  const env = process.env.IG_ACCESS_TOKEN!;
  if (!cached || cached.env !== env) {
    const page = (async () => {
      const envHash = createHash("sha256").update(env).digest("hex");
      const stored = await getCachedPageToken().catch(() => null);
      // The Page token differs from IG_ACCESS_TOKEN when that is a user token: the Sentry scrubber must know it too.
      if (stored?.envHash === envHash) {
        registerSecret(stored.token);
        return stored.token;
      }
      const resolved = await resolvePageToken(env);
      registerSecret(resolved);
      await setCachedPageToken({ envHash, token: resolved }, PAGE_TOKEN_TTL).catch((e) => console.warn("Page token cache write failed:", e));
      return resolved;
    })();
    cached = { env, page };
    page.catch(() => (cached = undefined));
  }
  return cached.page;
}

/** Forget the cached Page token (Reconnect), e.g. after the Page token was revoked. */
export async function resetPageToken() {
  cached = undefined;
  await clearCachedPageToken();
}

const call = async <T>(path: string, init?: RequestInit): Promise<T> => rawCall<T>(path, await token(), init);
/** A read whose failures are monitored (Sentry for 400/403/429, simplechat:errors:reads:<day>), without any auto-kill. */
const read = <T>(path: string): Promise<T> => guardedRead(() => call<T>(path), path);

export async function getInstagramAccount() {
  const r = await read<{ id: string; instagram_business_account?: { id: string; username: string } }>(
    "/me?fields=id,instagram_business_account{id,username}",
  );
  const ig = r.instagram_business_account;
  if (!ig) throw new Error(
      "IG_ACCESS_TOKEN must be a Page token, or a user token with access to a Page linked to your Instagram account",
    );
  return { igId: ig.id, username: ig.username };
}

// The Page subscription is what makes Meta deliver Instagram DM webhooks for its linked account.
export const subscribeWebhooks = () =>
  call("/me/subscribed_apps?subscribed_fields=messages,messaging_postbacks,feed", { method: "POST" });

export type Media = {
  id: string;
  media_type: string;
  thumbnail_url?: string;
  media_url?: string;
  permalink: string;
  timestamp: string;
  comments_count?: number;
  caption?: string;
};

const MEDIA_FIELDS = "id,media_type,thumbnail_url,media_url,permalink,timestamp,comments_count,caption";

/** One post by id, or undefined if it was deleted. */
export const getMedia = (id: string) => read<Media>(`/${id}?fields=${MEDIA_FIELDS}`).catch(() => undefined);

/** All videos/reels, newest first. Slow (one sequential call per 50 posts): go through lib/media.ts, which caches it. */
export async function listVideos(igId: string) {
  const out: Media[] = [];
  let after = "";
  // shortcut: stops at 500 posts; add a "load more" if the account grows past that.
  for (let page = 0; page < 10; page++) {
    const r = await read<{ data: Media[]; paging?: { cursors?: { after?: string }; next?: string } }>(
      `/${igId}/media?fields=${MEDIA_FIELDS}&limit=50${
        after ? `&after=${after}` : ""
      }`,
    );
    out.push(...r.data.filter((m) => m.media_type === "VIDEO"));
    after = r.paging?.cursors?.after ?? "";
    if (!r.paging?.next || !after) break;
  }
  return out;
}

// ─── Retries ─────────────────────────────────────────────────────────────
// A send is retried once, 2 s later, only if it failed in transit: connection reset or timed out, or a 5xx from Meta.
// A 4xx is never retried (the guard logs and counts it), except a 400 on a quick-reply button: see sendPrivateReply.
export const retryPolicy = { delayMs: 2000 }; // tests shorten it
// Node's fetch (undici) reports a reset or a timeout as a TypeError("fetch failed") whose `cause` carries the code.
const TRANSIENT_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]);

export function isTransient(e: unknown) {
  if (e instanceof MetaError) return e.status >= 500;
  for (let c = e, depth = 0; c && typeof c === "object" && depth < 5; c = (c as { cause?: unknown }).cause, depth++)
    if (TRANSIENT_CODES.has(String((c as { code?: unknown }).code))) return true;
  return false;
}

async function retryTransient<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isTransient(e)) throw e;
    console.warn(`Meta call failed in transit, retrying once in ${retryPolicy.delayMs} ms:`, e instanceof Error ? e.message : e);
    await new Promise((r) => setTimeout(r, retryPolicy.delayMs));
    return fn();
  }
}

/** A call that sends something (DM or public reply): goes through the kill switch and the 403 monitoring. */
const send = (path: string, init: RequestInit) => guardedSend(() => retryTransient(() => call(path, init)), path);

type QuickReply = { content_type: "text"; title: string; payload: string };

// igId is kept for logging/compat; the Page token sends as the Page-linked Instagram account.
function sendMessage(_igId: string, recipient: object, text: string, quickReplies?: QuickReply[]) {
  return send("/me/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient, message: quickReplies ? { text, quick_replies: quickReplies } : { text } }),
  });
}

export const sendDM = (igId: string, igsid: string, text: string, quickReplies?: QuickReply[]) =>
  sendMessage(igId, { id: igsid }, text, quickReplies);

/**
 * Meta refused the "open website" button (400). The one documented exception to "no retry on a 4xx" besides the
 * private reply's quick reply: Meta can refuse a URL button for technical reasons (domain, length, template). The
 * text fallback (lib/bot.ts, sendLink) keeps the link delivered to the person who just opted in. Not extended to
 * other 4xx (403, 429...), nor to quick replies or plain text DMs.
 */
export class UrlButtonRejected extends Error {
  readonly meta: MetaError;
  constructor(meta: MetaError) {
    super(`URL button rejected by Meta: ${meta.message}`, { cause: meta });
    this.meta = meta;
  }
}

type Message = { attachment?: { type?: string; payload?: { buttons?: { type?: string }[] } } };
const hasUrlButton = (m: Message) => m.attachment?.type === "template" && !!m.attachment.payload?.buttons?.some((b) => b.type === "web_url");

/** A DM with an "open website" button under the text (button template; only after the user messaged us). */
export async function sendLinkButton(igsid: string, text: string, title: string, url: string) {
  const message = { attachment: { type: "template", payload: { template_type: "button", text, buttons: [{ type: "web_url", url, title }] } } };
  try {
    return await send("/me/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: { id: igsid }, message }),
    });
  } catch (e) {
    if (e instanceof MetaError && e.status === 400 && hasUrlButton(message)) throw new UrlButtonRejected(e);
    throw e;
  }
}

/** Public reply under a comment (needs instagram_manage_comments). */
export const replyToComment = (commentId: string, message: string) =>
  send(`/${commentId}/replies?message=${encodeURIComponent(message)}`, { method: "POST" });

/**
 * The one allowed DM in reply to a comment, with the opt-in button. Meta documents text only for private replies,
 * so if Meta refuses the quick-reply button (400) we send `fallbackText` instead (which asks them to reply: any reply
 * counts). Any other failure (403, 429, other 4xx, kill switch, network after its retry) is not retried as text.
 */
export async function sendPrivateReply(igId: string, commentId: string, text: string, button: QuickReply, fallbackText: string) {
  try {
    await sendMessage(igId, { comment_id: commentId }, text, [button]);
    return "button" as const;
  } catch (e) {
    if (!(e instanceof MetaError && e.status === 400)) throw e;
    console.warn("Private reply: quick-reply button refused (400), sending as text:", e.message);
    await sendMessage(igId, { comment_id: commentId }, fallbackText);
    return "text" as const;
  }
}

/** Needs the user to have messaged us first (tapping our quick reply counts). */
export const followsMe = async (igsid: string) =>
  (await read<{ is_user_follow_business?: boolean }>(`/${igsid}?fields=is_user_follow_business`)).is_user_follow_business ===
  true;
