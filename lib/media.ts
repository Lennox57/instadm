import { after } from "next/server";
import { getMedia, listVideos, type Media } from "./ig";
import { getAccount, getMediaInfo, getVideoCache, setMediaInfo, setVideoCache, type MediaInfo } from "./store";

// Listing every post takes one sequential Meta call per 50 posts (often 10+ seconds), so the list lives in Redis.
// Fresh for 10 minutes; after that it is still served but refreshed in the background. The reel picker refetches
// synchronously past 1 hour so a reel you just posted shows up. Instagram CDN thumbnail URLs expire, so the cache
// itself is dropped after 3 days.
const FRESH_MS = 10 * 60 * 1000;
const PICKER_MAX_MS = 60 * 60 * 1000;
const MAX_AGE_S = 3 * 24 * 60 * 60;

async function refreshVideos(igId: string) {
  const videos = await listVideos(igId);
  await setVideoCache(videos, MAX_AGE_S);
  return videos;
}

function refreshLater() {
  after(async () => {
    const account = await getAccount();
    if (account) await refreshVideos(account.igId).catch((e) => console.error("Background video refresh failed:", e));
  });
}

/** Every video on the account (reel picker). Fast unless the cache is empty. */
export async function videosFor(igId: string): Promise<Media[]> {
  const cache = await getVideoCache();
  if (!cache || Date.now() - cache.at > PICKER_MAX_MS) return refreshVideos(igId);
  if (Date.now() - cache.at > FRESH_MS) refreshLater();
  return cache.videos;
}

/**
 * Just the given posts (dashboards). With an empty cache, fetches them in parallel instead of listing everything.
 * `fetchMissing` also looks up ids the cached list lacks (one reel's editor); lists skip that so deleted reels
 * don't cost a Meta call on every render.
 */
export async function mediaByIds(ids: string[], fetchMissing = false): Promise<Map<string, Media>> {
  const cache = await getVideoCache();
  if (!cache) refreshLater();
  else if (Date.now() - cache.at > FRESH_MS) refreshLater();
  const out = new Map((cache?.videos ?? []).map((v) => [v.id, v]));
  const missing = cache && !fetchMissing ? [] : ids.filter((id) => !out.has(id));
  for (const m of await Promise.all(missing.map(getMedia))) if (m) out.set(m.id, m);
  return out;
}

/**
 * Publication date and type of a commented media (global rules). From the cached reel list when it is there,
 * else Redis, else one Meta call whose answer is kept 30 days. Null if Meta can't find it.
 */
export async function mediaInfo(id: string): Promise<MediaInfo | null> {
  const fromList = (await getVideoCache())?.videos.find((v) => v.id === id);
  if (fromList) return { timestamp: fromList.timestamp, media_type: fromList.media_type };
  const stored = await getMediaInfo(id);
  if (stored) return stored;
  const m = await getMedia(id);
  if (!m) return null;
  const info = { timestamp: m.timestamp, media_type: m.media_type };
  await setMediaInfo(id, info).catch((e) => console.warn("Media info cache write failed:", e));
  return info;
}
