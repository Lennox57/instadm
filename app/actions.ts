"use server";

import { timingSafeEqual, createHash, randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { maskToken } from "@/lib/alerts";
import { getInstagramAccount, resetPageToken, subscribeWebhooks } from "@/lib/ig";
import { clearSession, isLoggedIn, setSession } from "@/lib/session";
import { DEFAULT_LINK_BUTTON, LINK_BUTTON_MAX, LINK_TEXT_MAX, QUICK_REPLY_MAX, RULE_SCOPES, charCount, cleanVariants, isHttpUrl, isGlobalKey, isRuleKey, ruleScope, type RuleScope } from "@/lib/util";
import { clearVideoCache, deleteRule, getRule, setAccount, setRule, unbindNextRule } from "@/lib/store";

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
    // Shown in the dashboard: never with a token in it (Meta URLs carry it in their query string).
    return { error: e instanceof Error ? maskToken(e.message) : "Impossible de joindre Instagram" };
  }
  revalidatePath("/", "layout");
  return { ok: true, at: Date.now() };
}

/**
 * Creates or updates a rule. `scope` = "reel" saves it under the reel's media id (as before); "future" / "all" save
 * a global rule under its "g<hex>" key, created here on first save. A rule keeps its kind: a one-reel rule can't
 * become global or the reverse (the form disables those options), but a global rule can switch future <-> all.
 */
export async function saveRule(_prev: FormState, f: FormData): Promise<FormState> {
  if (!(await isLoggedIn())) return { error: "Session expirée, reconnecte-toi" };

  const scope = text(f, "scope", 10) as RuleScope;
  if (!RULE_SCOPES.includes(scope)) return { error: "Choisis à quels reels la règle s’applique" };
  const existingKey = text(f, "ruleKey", 64);
  if (existingKey && !isRuleKey(existingKey)) return { error: "Règle invalide" };

  let key: string;
  if (scope === "reel") {
    key = text(f, "mediaId", 64);
    if (!/^\d+$/.test(key)) return { error: "Choisis un reel" };
    if (existingKey && existingKey !== key) return { error: "Une règle globale ne peut pas devenir une règle de reel" };
  } else {
    if (existingKey && !isGlobalKey(existingKey)) return { error: "Une règle de reel ne peut pas devenir globale : crée une nouvelle règle" };
    key = existingKey || `g${randomBytes(6).toString("hex")}`;
  }
  const previous = existingKey ? await getRule(existingKey) : null;
  if (existingKey && !previous) return { error: "Cette règle n’existe plus" };

  const rule = {
    enabled: f.get("enabled") === "on",
    keywords: text(f, "keywords", 200),
    dmMessages: cleanVariants(f.getAll("dmMessages"), 1000),
    optInButtonText: text(f, "optInButtonText", 80) || undefined,
    linkMessage: text(f, "linkMessage"),
    linkUrl: text(f, "linkUrl", 2000) || undefined,
    linkButtonText: text(f, "linkButtonText", 80) || undefined,
    followGate: f.get("followGate") === "on",
    followText: text(f, "followText"),
    publicReplies: cleanVariants(f.getAll("publicReplies"), 1000),
    scope,
    // "next" / "future" rules cover reels published from their creation on; editing doesn't move that date, but a
    // rule switched to "next" waits for the reel published after the switch, not one already out.
    createdAt: previous && !(scope === "next" && ruleScope(previous) !== "next") ? (previous.createdAt ?? Date.now()) : Date.now(),
    // A "next reel" rule stays on the reel it attached to; switching to another scope forgets it.
    boundMediaId: scope === "next" ? previous?.boundMediaId : undefined,
  };
  if (rule.enabled && (!rule.dmMessages.length || !rule.linkMessage)) return { error: "Remplis le premier DM et le message avec le lien" };
  if (rule.optInButtonText && charCount(rule.optInButtonText) > QUICK_REPLY_MAX)
    return { error: `Le texte du bouton du premier DM est limité à ${QUICK_REPLY_MAX} caractères` };
  if (rule.linkButtonText && charCount(rule.linkButtonText) > LINK_BUTTON_MAX)
    return { error: `Le texte du bouton lien est limité à ${LINK_BUTTON_MAX} caractères` };
  if (rule.linkUrl && !isHttpUrl(rule.linkUrl)) return { error: "Le lien du bouton doit être une adresse complète, ex. https://lecadranlibre.com" };
  if (rule.linkUrl && rule.linkMessage.length > LINK_TEXT_MAX) return { error: `Avec un bouton, le message avec le lien est limité à ${LINK_TEXT_MAX} caractères` };
  if (rule.linkUrl && !rule.linkButtonText) rule.linkButtonText = DEFAULT_LINK_BUTTON;
  if (!rule.linkUrl) rule.linkButtonText = undefined;
  if (rule.enabled && rule.followGate && !rule.followText) return { error: "Remplis le message « abonne-toi d’abord »" };

  await setRule(key, rule);
  if (previous?.boundMediaId && !rule.boundMediaId) await unbindNextRule(key);
  revalidatePath("/", "layout");
  // A new global rule gets its own page; React resets <form action> fields after submit, and re-rendering with the
  // saved rule makes that reset show the new values.
  if (!existingKey && scope !== "reel") redirect(`/automations/${key}`);
  return { ok: true, at: Date.now() };
}

/** "Actualiser" on the reel picker: drop the cached list so the page refetches it from Instagram. */
export async function refreshVideoList() {
  if (!(await isLoggedIn())) return;
  await clearVideoCache();
  revalidatePath("/automations/new");
}

export async function toggleAutomation(key: string) {
  if (!(await isLoggedIn()) || !isRuleKey(key)) return;
  const rule = await getRule(key);
  // An automation without a link can't be switched on; the editor explains what's missing.
  if (!rule || (!rule.enabled && !rule.linkMessage)) return;
  await setRule(key, { ...rule, enabled: !rule.enabled });
  revalidatePath("/", "layout");
}

export async function removeAutomation(key: string) {
  if (!(await isLoggedIn()) || !isRuleKey(key)) return;
  await deleteRule(key);
  revalidatePath("/", "layout");
  redirect("/automations");
}

export async function logout() {
  await clearSession();
  redirect("/login");
}
