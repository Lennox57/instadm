import { cache } from "react";
import type { Media } from "@/lib/ig";
import { mediaByIds, videosFor } from "@/lib/media";
import { getAccount, getEventsMany, getRule, getEvents, getRules, type Account } from "@/lib/store";
import { summarize } from "@/lib/util";

/** The connected account; the (dash) layout and the page share one Redis read per request. */
export const currentAccount = cache(getAccount);
// The (dash) layout only renders pages once an account is connected.
const account = async () => (await currentAccount()) as Account;

/** Home and the automations list: every automation with its reel and analytics. */
export async function loadAutomations() {
  const [acc, rules] = await Promise.all([account(), getRules()]);
  const ids = Object.keys(rules);
  const [media, events] = await Promise.all([mediaByIds(ids), getEventsMany(ids)]);
  const automations = ids.map((mediaId, i) => ({
    mediaId,
    rule: rules[mediaId],
    media: media.get(mediaId),
    events: events[i],
    stats: summarize(events[i]),
  }));
  automations.sort((a, b) => (b.media?.timestamp ?? "").localeCompare(a.media?.timestamp ?? ""));
  return { account: acc, automations };
}

/** Reel picker: every video, plus which ones already have an automation. */
export async function loadVideos() {
  const acc = await account();
  const [videos, rules] = await Promise.all([
    videosFor(acc.igId).catch((e): Media[] | null => (console.error("Could not load videos:", e), null)),
    getRules(),
  ]);
  return { videos: videos ?? [], videosError: !videos, automated: new Set(Object.keys(rules)) };
}

/** One reel's editor: its rule and analytics if it is automated. */
export async function loadAutomation(mediaId: string) {
  const [acc, rule, events, media] = await Promise.all([account(), getRule(mediaId), getEvents(mediaId), mediaByIds([mediaId], true)]);
  return { account: acc, rule, events, stats: rule ? summarize(events) : undefined, media: media.get(mediaId) };
}
