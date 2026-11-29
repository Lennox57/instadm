import { cache } from "react";
import type { Media } from "@/lib/ig";
import { mediaByIds, videosFor } from "@/lib/media";
import { getAccount, getEventsMany, getRule, getEvents, getRules, type Account } from "@/lib/store";
import { isGlobalKey, summarize } from "@/lib/util";

/** The connected account; the (dash) layout and the page share one Redis read per request. */
export const currentAccount = cache(getAccount);
// The (dash) layout only renders pages once an account is connected.
const account = async () => (await currentAccount()) as Account;

/** Home and the automations list: every rule with its reel (one-reel rules) and analytics. Global rules first. */
export async function loadAutomations() {
  const [acc, rules] = await Promise.all([account(), getRules()]);
  const keys = Object.keys(rules);
  // One-reel rules show their reel; "next reel" rules show the reel they attached to, once they have.
  const reelOf = (key: string) => (isGlobalKey(key) ? rules[key].boundMediaId : key);
  const reelIds = keys.map(reelOf).filter((id): id is string => !!id);
  const [media, events] = await Promise.all([mediaByIds(reelIds), getEventsMany(keys)]);
  const automations = keys.map((key, i) => ({
    key,
    rule: rules[key],
    media: media.get(reelOf(key) ?? ""),
    events: events[i],
    stats: summarize(events[i]),
  }));
  const rank = (a: (typeof automations)[number]) => (isGlobalKey(a.key) && !a.media ? `~${a.rule.createdAt ?? 0}` : a.media?.timestamp ?? "");
  automations.sort((a, b) => rank(b).localeCompare(rank(a)));
  return { account: acc, automations };
}

/** Reel picker: every video, plus which ones already have their own rule. */
export async function loadVideos() {
  const acc = await account();
  const [videos, rules] = await Promise.all([
    videosFor(acc.igId).catch((e): Media[] | null => (console.error("Could not load videos:", e), null)),
    getRules(),
  ]);
  return { account: acc, videos: videos ?? [], videosError: !videos, automated: Object.keys(rules).filter((k) => !isGlobalKey(k)) };
}

/** One rule's editor: the rule and its analytics if it exists, and the reel for a one-reel rule. */
export async function loadAutomation(key: string) {
  const [acc, rule, events] = await Promise.all([account(), getRule(key), getEvents(key)]);
  // A global rule has no reel, except a "next reel" rule once it attached itself to one.
  const reelId = isGlobalKey(key) ? rule?.boundMediaId : key;
  const media = reelId ? (await mediaByIds([reelId], true)).get(reelId) : undefined;
  return { account: acc, rule, events, stats: rule ? summarize(events) : undefined, media };
}
