"use server";

import { timingSafeEqual, createHash } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getInstagramAccount, resetPageToken, subscribeWebhooks } from "@/lib/ig";
import { clearSession, isLoggedIn, setSession } from "@/lib/session";
import { cleanVariants } from "@/lib/util";
import { clearVideoCache, deleteRule, getRule, setAccount, setRule } from "@/lib/store";

// Instagram rejects DM text over 1000 characters.
const text = (f: FormData, key: string, max = 1000) => String(f.get(key) ?? "").trim().slice(0, max);
const hash = (s: string) => createHash("sha256").update(s).digest();

export type FormState = { ok?: boolean; error?: string; at?: number };

export async function login(_prev: FormState, f: FormData): Promise<FormState> {
  const expected = process.env.DASHBOARD_PASSWORD;
  if (!expected) return { error: "DASHBOARD_PASSWORD n’est pas défini sur le serveur" };
  // Hash both sides so the comparison is constant-time regardless of length.
  if (!timingSafeEqual(hash(String(f.get("password") ?? "")), hash(expected))) return { error: "Mot de passe incorrect" };
  await setSession();
  redirect("/");
}

/** Reads the IG account behind IG_ACCESS_TOKEN and subscribes it to webhooks. Safe to run again after changing the token. */
export async function connect(): Promise<FormState> {
  if (!(await isLoggedIn())) return { error: "Session expirée, reconnecte-toi" };
  try {
    // Reconnect starts from scratch: re-resolve the Page token and reload the reel list on next view.
    await Promise.all([resetPageToken(), clearVideoCache()]);
    const [account] = await Promise.all([getInstagramAccount(), subscribeWebhooks()]);
    await setAccount(account);
  } catch (e) {
    console.error("Connect failed:", e);
    return { error: e instanceof Error ? e.message : "Impossible de joindre Instagram" };
  }
  revalidatePath("/", "layout");
  return { ok: true, at: Date.now() };
}

export async function saveRule(_prev: FormState, f: FormData): Promise<FormState> {
  if (!(await isLoggedIn())) return { error: "Session expirée, reconnecte-toi" };

  const mediaId = text(f, "mediaId", 64);
  if (!/^\d+$/.test(mediaId)) return { error: "Vidéo invalide" };

  const rule = {
    enabled: f.get("enabled") === "on",
    keywords: text(f, "keywords", 200),
    dmMessages: cleanVariants(f.getAll("dmMessages"), 1000),
    linkMessage: text(f, "linkMessage"),
    followGate: f.get("followGate") === "on",
    followText: text(f, "followText"),
    publicReplies: cleanVariants(f.getAll("publicReplies"), 1000),
  };
  if (rule.enabled && (!rule.dmMessages.length || !rule.linkMessage)) return { error: "Remplis le premier DM et le message avec le lien" };
  if (rule.enabled && rule.followGate && !rule.followText) return { error: "Remplis le message « abonne-toi d’abord »" };

  await setRule(mediaId, rule);
  // React resets <form action> fields after submit; re-rendering with the saved rule makes the reset show the new values.
  revalidatePath("/", "layout");
  return { ok: true, at: Date.now() };
}

/** "Actualiser" on the reel picker: drop the cached list so the page refetches it from Instagram. */
export async function refreshVideoList() {
  if (!(await isLoggedIn())) return;
  await clearVideoCache();
  revalidatePath("/automations/new");
}

export async function toggleAutomation(mediaId: string) {
  if (!(await isLoggedIn()) || !/^\d+$/.test(mediaId)) return;
  const rule = await getRule(mediaId);
  // An automation without a link can't be switched on; the editor explains what's missing.
  if (!rule || (!rule.enabled && !rule.linkMessage)) return;
  await setRule(mediaId, { ...rule, enabled: !rule.enabled });
  revalidatePath("/", "layout");
}

export async function removeAutomation(mediaId: string) {
  if (!(await isLoggedIn()) || !/^\d+$/.test(mediaId)) return;
  await deleteRule(mediaId);
  revalidatePath("/", "layout");
  redirect("/automations");
}

export async function logout() {
  await clearSession();
  redirect("/login");
}
