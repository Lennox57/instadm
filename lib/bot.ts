import { alert } from "./alerts";
import { dmPool } from "./dmVariants";
import { killed, pausedUntil, SendBlocked, SendPaused } from "./guard";
import { followsMe, replyToComment, sendDM, sendLinkButton, sendPrivateReply, UrlButtonRejected } from "./ig";
import { blackoutResume, inBlackout, isHardened, nextSendAt } from "./hardened";
import { mediaInfo } from "./media";
import { enqueue } from "./queue";
import { bindNextRule, clearPending, firstTime, getAccount, getPending, getRule, getRules, logEvent, setPending, takeJob, type Account, type CommentJob, type Rule } from "./store";
import { DEFAULT_LINK_BUTTON, DEFAULT_OPT_IN_BUTTON, firstDmText, isRuleKey, linkAsText, matchesKeyword, pickGlobalRule, pickVariant, ruleScope, variantId, type DmEvent, type DmStatus } from "./util";

// Quick-reply titles are cut at 20 characters. Payload = "GET:<rule key>" (the media id for a one-reel rule, so
// buttons sent before global rules existed still work).
const linkButton = (key: string, title?: string) => ({ content_type: "text" as const, title: title?.trim() || DEFAULT_OPT_IN_BUTTON, payload: `GET:${key}` });
const followedButton = (key: string) => ({ content_type: "text" as const, title: "Je suis abonné ✅", payload: `GET:${key}` });
// If Instagram refuses the button on the private reply (400), the plain-text fallback asks for a reply instead.
const replyHint = "Réponds à ce message pour recevoir le lien 🔗";

type CommentValue = {
  id?: string;
  comment_id?: string;
  text?: string;
  from?: { id: string; username?: string };
  media?: { id: string };
};

type MessagingEvent = {
  sender: { id: string };
  message?: { mid: string; text?: string; is_echo?: boolean; quick_reply?: { payload: string } };
  postback?: { mid: string; payload: string };
};

type WebhookBody = {
  object: string;
  entry?: { id: string; changes?: { field: string; value: CommentValue }[]; messaging?: MessagingEvent[] }[];
};

/**
 * The rule for a comment on `mediaId`: the reel's own rule if it has one (it always wins, even paused or without a
 * keyword match), else the global rule picked by pickGlobalRule. A "next reel" rule that is still waiting attaches
 * itself to this reel here; if another reel won that race, it is dropped and the pick runs again. Null = not automated.
 */
async function findRule(mediaId: string, text: string): Promise<[key: string, rule: Rule] | null> {
  const own = await getRule(mediaId);
  if (own) return [mediaId, own];
  let globals = Object.entries(await getRules()).filter(([, r]) => ruleScope(r) !== "reel");
  if (!globals.length) return null;
  const info = await mediaInfo(mediaId);
  if (!info) {
    console.warn(`Comment skipped: media ${mediaId} not found on Instagram`);
    return null;
  }
  for (;;) {
    const picked = pickGlobalRule(globals, { id: mediaId, ...info }, text);
    if (!picked) return null;
    const [key, rule] = picked;
    if (ruleScope(rule) !== "next" || rule.boundMediaId) return picked;
    const bound = await bindNextRule(key, mediaId);
    if (bound === mediaId) {
      console.log(`Next-reel rule ${key} attached to media ${mediaId}`);
      return [key, { ...rule, boundMediaId: bound }];
    }
    globals = globals.map(([k, r]) => (k === key ? [k, { ...r, boundMediaId: bound }] : [k, r]));
  }
}

/**
 * Step 1: someone comments on an automated reel -> one private-reply DM (greeting only) + the opt-in button.
 * With SIMPLECHAT_HARDENED the DM is scheduled (random delay) instead of sent right away; runJob sends it.
 */
async function onComment(account: Account, v: CommentValue) {
  const commentId = v.id ?? v.comment_id; // Meta's examples use either key depending on login type
  const mediaId = v.media?.id;
  const from = v.from?.id;
  if (!commentId || !mediaId || !from) return console.log("Comment skipped: missing ids");
  if (from === account.igId) return console.log("Comment skipped: your own comment");

  const found = await findRule(mediaId, v.text ?? "");
  if (!found) return console.log(`Comment skipped: no automation for media ${mediaId}`);
  const [key, rule] = found;
  if (!(await firstTime(`c:${commentId}`))) return console.log("Comment skipped: already handled");

  // Every comment on an automated video is recorded, so the dashboard shows who commented and what they got.
  const log: LogStatus = (status, variants) =>
    logEvent(key, { at: Date.now(), igsid: from, username: v.from?.username, text: v.text ?? "", mediaId, status, ...variants });
  if (!rule.enabled) return log("paused");
  if (!matchesKeyword(v.text ?? "", rule.keywords)) return log("no_match");

  const target: Target = { key, commentId, mediaId, from, username: v.from?.username };
  if (!isHardened()) return sendFirstDm(account, rule, target, log);
  if (await killed()) return log("skipped");
  try {
    await enqueue({ type: "comment", ...target }, nextSendAt(Date.now()));
  } catch (err) {
    await log("failed");
    throw err;
  }
  await log("queued");
}

type LogStatus = (status: DmStatus, variants?: Pick<DmEvent, "dmVariant" | "replyVariant">) => Promise<unknown>;
type Target = Omit<CommentJob, "type">;

/** The private reply to a comment, then the public reply under it. */
async function sendFirstDm(account: Account, rule: Rule, target: Target, log: LogStatus) {
  const { key, commentId, from, username } = target;
  if (await killed()) return log("skipped");

  // One variant of each message, picked uniformly at random per comment. The link waits for the tap (step 2).
  const dmMessage = pickVariant(isHardened() ? dmPool(rule.dmMessages) : rule.dmMessages) ?? "";
  const text = firstDmText(dmMessage, username ?? "toi");
  try {
    await setPending(from, key);
    const sent = await sendPrivateReply(account.igId, commentId, text, linkButton(key, rule.optInButtonText), [text, replyHint].filter(Boolean).join("\n\n"));
    console.log(`Private reply ${sent === "button" ? "with button" : "as text (button refused)"} sent for comment ${commentId}, rule ${key}`);
  } catch (err) {
    // A rate-limit pause that started meanwhile: nothing went out, so the reply waits for the end of the pause.
    if (err instanceof SendPaused) {
      await enqueue({ type: "comment", ...target }, nextSendAt(err.until));
      console.warn(`Private reply for comment ${commentId} postponed: ${err.message}`);
      return log("queued");
    }
    await log(err instanceof SendBlocked ? "skipped" : "failed");
    throw err;
  }

  // Public "check your DMs" nudge, only after the DM went out. Logged with the event only if it was posted.
  const reply = pickVariant(rule.publicReplies);
  let replyVariant: string | undefined;
  if (reply) {
    try {
      await replyToComment(commentId, reply);
      replyVariant = variantId(reply);
      console.log(`Public reply posted on comment ${commentId}`);
    } catch (err) {
      console.error("Public reply failed (DM was still sent):", err);
    }
  }
  await log("button_sent", { dmVariant: dmMessage ? variantId(dmMessage) : undefined, replyVariant });
}

/** A delayed send is due (app/api/jobs/send). The rule is read again: it may have been paused or deleted meanwhile. */
export async function runJob(id: string) {
  const job = await takeJob(id);
  if (!job) return console.log(`Job ${id} skipped: already done or expired`);
  const account = await getAccount();
  if (!account || !process.env.IG_ACCESS_TOKEN) return console.warn(`Job ${id} skipped: Instagram not connected`);
  const rule = await getRule(job.key);
  if (!rule) return console.log(`Job ${id} skipped: no rule ${job.key}`);
  // A late callback must not send at night either, nor during a rate-limit pause: it waits, it is not dropped.
  if (inBlackout(Date.now())) return enqueue(job, nextSendAt(Date.now()));
  const paused = await pausedUntil();
  if (paused) {
    console.warn(`Job ${id} postponed: sending paused until ${new Date(paused.until).toISOString()} (${paused.reason})`);
    return enqueue(job, nextSendAt(paused.until));
  }
  if (job.type === "tap") {
    try {
      await answerOptIn(account, job.from, job.key, rule);
    } catch (err) {
      console.error(`Job ${id} failed:`, err);
    }
    return;
  }
  // No `text`: the comment itself was already recorded when it was queued.
  const log: LogStatus = (status, variants) =>
    logEvent(job.key, { at: Date.now(), igsid: job.from, username: job.username, mediaId: job.mediaId, status, ...variants });
  if (!rule.enabled) {
    await log("skipped");
    return console.log(`Job ${id} skipped: rule ${job.key} is paused`);
  }
  try {
    await sendFirstDm(account, rule, job, log);
  } catch (err) {
    console.error(`Job ${id} failed:`, err); // not retried: the DM may have gone out
  }
}

/**
 * Step 2: they tap the opt-in button (their explicit opt-in) or reply anything while a link is pending
 * -> follow check if the rule asks for it -> the link message, or "follow first" with a "Je suis abonné ✅" button.
 * No tap, no reply: no second DM.
 */
async function onMessage(account: Account, e: MessagingEvent) {
  const sender = e.sender?.id;
  const mid = e.message?.mid ?? e.postback?.mid;
  if (e.message?.is_echo || sender === account.igId) return; // our own outgoing messages
  if (!sender || !mid) return console.log("Message skipped: missing sender or message id");
  if (!(await firstTime(`m:${mid}`))) return console.log("Message skipped: already handled");

  const payload = e.message?.quick_reply?.payload ?? e.postback?.payload ?? "";
  const key = payload.startsWith("GET:") ? payload.slice(4) : await getPending(sender);
  if (!key) return console.log("Message skipped: not part of an auto-DM flow");
  if (!isRuleKey(key)) return console.log("Message skipped: unknown button payload");

  const rule = await getRule(key);
  if (!rule) return console.log(`Message skipped: no rule ${key}`);
  console.log(`Opt-in for rule ${key} (${payload ? "button" : "reply"})`);

  if (isHardened() && inBlackout(Date.now())) {
    // Several taps in one night get one answer in the morning.
    if (!(await firstTime(`tap:${sender}:${key}:${blackoutResume(Date.now())}`))) return console.log("Opt-in already waiting for the morning");
    await enqueue({ type: "tap", key, from: sender }, nextSendAt(Date.now()));
    return console.log("Night blackout: the answer waits until 07:01");
  }
  const paused = await pausedUntil();
  if (paused) {
    // Same as the night: several taps during one pause get one answer when it ends.
    if (!(await firstTime(`tap:${sender}:${key}:${paused.until}`))) return console.log("Opt-in already waiting for the end of the pause");
    await enqueue({ type: "tap", key, from: sender }, nextSendAt(paused.until));
    return console.warn(`Opt-in answer postponed: sending paused (${paused.reason})`);
  }
  await answerOptIn(account, sender, key, rule);
}

/** The answer to an opt-in: the link, or "follow first" if the rule asks for it and they don't follow. */
async function answerOptIn(account: Account, sender: string, key: string, rule: Rule) {
  // The link stays pending: they can tap again once sending is back on.
  if (await killed()) return console.warn("Opt-in not answered: kill switch is on");
  if (rule.followGate) {
    let follows = true;
    try {
      follows = await followsMe(sender);
    } catch (err) {
      // Fail open: a broken lookup should not trap people in a "follow first" loop.
      console.error("Follow check failed, sending link anyway:", err);
    }
    if (!follows) {
      await sendDM(account.igId, sender, rule.followText, [followedButton(key)]);
      await logEvent(key, { at: Date.now(), igsid: sender, status: "follow_asked" });
      return console.log("Sent follow-first message");
    }
  }

  await sendLink(account, sender, rule);
  await clearPending(sender);
  await logEvent(key, { at: Date.now(), igsid: sender, status: "link_sent" });
  console.log("Sent link message");
}

/**
 * The 2nd DM: the link message, with an "open website" button if the rule has one.
 * Documented exception to "no retry on a 4xx": Meta can refuse a URL button for technical reasons (domain, length,
 * template). The text fallback keeps the link delivered to the person who just opted in. Only a 400 on the URL button
 * (UrlButtonRejected, lib/ig.ts) gets it: not extended to other 4xx (403, 429...) nor to quick replies.
 */
async function sendLink(account: Account, to: string, rule: Rule) {
  if (rule.linkUrl) {
    try {
      return await sendLinkButton(to, rule.linkMessage, rule.linkButtonText || DEFAULT_LINK_BUTTON, rule.linkUrl);
    } catch (e) {
      if (!(e instanceof UrlButtonRejected)) throw e;
      const meta = (e.meta.body ?? {}) as { code?: number; error_subcode?: number; message?: string; fbtrace_id?: string };
      await alert("warning", "sendLink_url_button_rejected", {
        status: e.meta.status,
        meta_error_code: meta.code,
        meta_error_subcode: meta.error_subcode,
        meta_error_message: meta.message,
        trace_id: meta.fbtrace_id ?? e.meta.request?.traceId,
      });
    }
  }
  await sendDM(account.igId, to, linkAsText(rule));
}

export async function handleWebhook(body: WebhookBody) {
  if (body.object !== "instagram") return;
  const account = await getAccount();
  if (!account || !process.env.IG_ACCESS_TOKEN) return console.warn("Webhook ignored: Instagram not connected");

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      console.log(`Event: ${change.field}`);
      if (change.field !== "comments") continue;
      try {
        await onComment(account, change.value);
      } catch (err) {
        console.error("Comment handling failed:", err);
      }
    }
    for (const event of entry.messaging ?? []) {
      console.log(`Event: ${event.postback ? "postback" : event.message?.quick_reply ? "quick reply" : event.message?.is_echo ? "echo" : "message"}`);
      try {
        await onMessage(account, event);
      } catch (err) {
        console.error("Message handling failed:", err);
      }
    }
  }
}
