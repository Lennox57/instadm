"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { saveRule, type FormState } from "./actions";
import { SubmitButton, Toast } from "./Forms";
import { Thumb, fmtDate } from "./ui";
import { VariantList } from "./VariantList";
import type { Media } from "@/lib/ig";
import type { Rule } from "@/lib/store";
import { DEFAULT_LINK_BUTTON, DEFAULT_OPT_IN_BUTTON, LINK_BUTTON_MAX, LINK_TEXT_MAX, QUICK_REPLY_MAX, charCount, ruleScope, type RuleScope } from "@/lib/util";

/**
 * Create or edit a rule. `ruleKey` = the rule being edited (none = new). `mediaId` = the reel of a one-reel rule.
 * A new rule without a reel shows the scope choice with "Tous mes futurs reels" preselected; picking "Un reel
 * spécifique" swaps the form for the reel picker (`videos`).
 */
export function RuleForm({
  ruleKey,
  mediaId,
  rule,
  username,
  videos,
  automated,
  boundMedia,
}: {
  ruleKey?: string;
  mediaId?: string;
  rule: Rule;
  username: string;
  videos?: Media[];
  automated?: string[];
  boundMedia?: Media; // "next reel" rule: the reel it attached to
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveRule, {});
  const [scope, setScope] = useState<RuleScope>(ruleScope(rule));
  // A rule keeps its kind once saved (one reel vs global); a reel opened from the picker is a one-reel rule.
  const lockedTo = ruleKey ? (ruleScope(rule) === "reel" ? "reel" : "global") : mediaId ? "reel" : null;
  const disabled = (s: RuleScope) => (lockedTo === "reel" ? s !== "reel" : lockedTo === "global" ? s === "reel" : false);
  // Mirrors the fields the preview shows; inputs stay uncontrolled so React's post-submit reset keeps working.
  const [draft, setDraft] = useState(rule);
  const set = (k: keyof Rule) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setDraft((d) => ({ ...d, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));

  return (
    <div className="editor">
      <form action={action} className="rule panel">
        <input type="hidden" name="ruleKey" value={ruleKey ?? ""} />
        <input type="hidden" name="mediaId" value={mediaId ?? ""} />

        <fieldset className="scope">
          <legend>La règle s’applique à</legend>
          <label>
            <input type="radio" name="scope" value="reel" checked={scope === "reel"} disabled={disabled("reel")} onChange={() => setScope("reel")} />
            <span>
              📱 Un reel spécifique
              <span className="hint">{mediaId ? "Le reel ci-dessus." : lockedTo === "global" ? "Une règle globale reste globale." : "Choisis le reel juste en dessous."}</span>
            </span>
          </label>
          <label>
            <input type="radio" name="scope" value="next" checked={scope === "next"} disabled={disabled("next")} onChange={() => setScope("next")} />
            <span>
              ⏭️ Mon prochain reel
              <span className="hint">
                {rule.boundMediaId && ruleScope(rule) === "next"
                  ? `Attachée à ton reel ${boundMedia ? `du ${fmtDate(boundMedia.timestamp)}` : rule.boundMediaId}. Les reels suivants ne sont pas concernés.`
                  : "Prépare la règle à l’avance : elle s’appliquera au premier reel que tu publieras après l’avoir enregistrée, et à lui seul."}
                {lockedTo === "reel" && " Pour ça, crée une nouvelle règle."}
              </span>
            </span>
          </label>
          <label>
            <input type="radio" name="scope" value="future" checked={scope === "future"} disabled={disabled("future")} onChange={() => setScope("future")} />
            <span>
              🆕 Tous mes futurs reels
              <span className="hint">
                {rule.createdAt && ruleKey ? `Reels publiés depuis le ${fmtDate(rule.createdAt)}.` : "Chaque reel que tu publieras à partir de maintenant, sans rien reconfigurer."}
                {lockedTo === "reel" && " Pour ça, crée une nouvelle règle."}
              </span>
            </span>
          </label>
          <label>
            <input type="radio" name="scope" value="all" checked={scope === "all"} disabled={disabled("all")} onChange={() => setScope("all")} />
            <span>
              🌐 Tous mes reels (actuels + futurs)
              <span className="hint">Un reel qui a sa propre règle garde la sienne.</span>
            </span>
          </label>
        </fieldset>

        {scope === "reel" && !mediaId ? (
          <ReelPicker videos={videos ?? []} automated={automated ?? []} />
        ) : (
          <>
            <label className="toggle">
              <input type="checkbox" name="enabled" defaultChecked={rule.enabled} />
              Active : envoyer un DM aux personnes qui commentent{" "}
              {scope === "reel" ? "ce reel" : scope === "next" ? "mon prochain reel" : scope === "future" ? "mes futurs reels" : "mes reels"}
            </label>

            <label>
              Mots-clés déclencheurs <span className="hint">Séparés par des virgules. Laisse vide pour répondre à tous les commentaires.</span>
              <input name="keywords" defaultValue={rule.keywords} onChange={set("keywords")} placeholder="lien, prix, info" />
            </label>

            <VariantList
              name="dmMessages"
              legend="Premier DM"
              hint={"Envoyé avec le bouton ci-dessous, sans le lien. {username} est remplacé par son pseudo."}
              values={rule.dmMessages}
              onChange={(dmMessages) => setDraft((d) => ({ ...d, dmMessages }))}
            />

            <label>
              Bouton du premier DM{" "}
              <span className="hint">
                Le texte du bouton. La personne appuie dessus pour recevoir le lien. {QUICK_REPLY_MAX} caractères max (
                {charCount(draft.optInButtonText ?? "")}/{QUICK_REPLY_MAX}).
              </span>
              <input
                name="optInButtonText"
                defaultValue={rule.optInButtonText ?? ""}
                onChange={set("optInButtonText")}
                placeholder={DEFAULT_OPT_IN_BUTTON}
                aria-invalid={charCount(draft.optInButtonText ?? "") > QUICK_REPLY_MAX}
              />
            </label>

            <label>
              Message avec le lien <span className="hint">Envoyé dans un 2e DM, seulement quand la personne appuie sur le bouton.</span>
              <textarea
                name="linkMessage"
                rows={3}
                maxLength={draft.linkUrl ? LINK_TEXT_MAX : 1000}
                defaultValue={rule.linkMessage}
                onChange={set("linkMessage")}
                placeholder={draft.linkUrl ? "Ton quiz est prêt 👇" : "Et voilà : https://..."}
              />
            </label>

            <fieldset className="link-button">
              <legend>
                Bouton lien <span className="hint">Optionnel. Affiche un bouton cliquable sous le message au lieu d’une URL brute.</span>
              </legend>
              <div className="row">
                <label>
                  Texte du bouton <span className="hint">{LINK_BUTTON_MAX} caractères max.</span>
                  <input
                    name="linkButtonText"
                    maxLength={LINK_BUTTON_MAX}
                    defaultValue={rule.linkButtonText ?? ""}
                    onChange={set("linkButtonText")}
                    placeholder={DEFAULT_LINK_BUTTON}
                  />
                </label>
                <label>
                  Lien <span className="hint">Adresse complète.</span>
                  <input name="linkUrl" type="url" inputMode="url" defaultValue={rule.linkUrl ?? ""} onChange={set("linkUrl")} placeholder="https://lecadranlibre.com" />
                </label>
              </div>
            </fieldset>

            <label className="toggle">
              <input type="checkbox" name="followGate" defaultChecked={rule.followGate} onChange={set("followGate")} />
              Envoyer le lien aux abonnés uniquement
            </label>

            {draft.followGate ? (
              <label>
                Message « abonne-toi d’abord » <span className="hint">Envoyé aux non-abonnés avec un bouton « Je suis abonné ✅ ».</span>
                <textarea name="followText" rows={2} defaultValue={draft.followText} onChange={set("followText")} />
              </label>
            ) : (
              <input type="hidden" name="followText" value={draft.followText} />
            )}

            <VariantList
              name="publicReplies"
              legend="Réponse publique sous le commentaire"
              hint="Publiée après le DM pour que la personne pense à vérifier ses messages. Laisse vide pour désactiver."
              values={rule.publicReplies}
              onChange={(publicReplies) => setDraft((d) => ({ ...d, publicReplies }))}
              rows={1}
            />

            <div className="row">
              <SubmitButton label="Enregistrer la règle" busy="Enregistrement…" className="button primary" pending={pending} />
              {state.error && <span role="alert" className="err">{state.error}</span>}
              <Toast state={state} message="Règle enregistrée" />
            </div>
          </>
        )}
      </form>

      {!(scope === "reel" && !mediaId) && <Preview rule={draft} username={username} />}
    </div>
  );
}

/** What a commenter sees in their Instagram inbox, updated as you type. Cycles through the variants on demand. */
function Preview({ rule, username }: { rule: Rule; username: string }) {
  const name = "sam";
  const [n, setN] = useState(0);
  const dms = rule.dmMessages.map((m) => m.trim()).filter(Boolean);
  const replies = rule.publicReplies.map((r) => r.trim()).filter(Boolean);
  const variants = Math.max(dms.length, replies.length, 1);
  const greeting = (dms[n % Math.max(dms.length, 1)] ?? "").replaceAll("{username}", name);
  const publicReply = replies[n % Math.max(replies.length, 1)];
  const optIn = rule.optInButtonText?.trim() || DEFAULT_OPT_IN_BUTTON;
  const link = rule.linkMessage.trim() || (rule.linkUrl?.trim() ? "Ton message apparaît ici" : "Ton lien apparaît ici");
  const keyword = rule.keywords.split(",")[0]?.trim() || "le lien stp 🙏";

  return (
    <aside className="phone" aria-label="Aperçu du DM">
      <div className="phone-head">
        <span className="avatar sm">{username[0]?.toUpperCase()}</span>@{username}
        {variants > 1 && (
          <button type="button" className="button ghost small phone-cycle" onClick={() => setN((x) => x + 1)} title="Voir une autre variante">
            Variante {(n % variants) + 1}/{variants} ›
          </button>
        )}
      </div>
      <div className="phone-note">@{name} a commenté « {keyword} » sur ton reel</div>
      {publicReply && <div className="phone-note">Tu as répondu publiquement : « {publicReply} »</div>}
      <div className="msg them">{greeting || "Ton premier DM apparaît ici"}</div>
      <span className="quick">{optIn}</span>
      <div className="phone-note">si la personne appuie sur le bouton</div>
      <div className="msg me">{optIn}</div>
      {rule.followGate && (
        <>
          <div className="msg them">{rule.followText}</div>
          <span className="quick">Je suis abonné ✅</span>
          <div className="phone-note">après abonnement et clic</div>
        </>
      )}
      <div className="msg them">{link}</div>
      {rule.linkUrl?.trim() && (
        <span className="msg-button" title={rule.linkUrl}>
          {rule.linkButtonText?.trim() || DEFAULT_LINK_BUTTON} ↗
        </span>
      )}
    </aside>
  );
}

/** "Un reel spécifique" on a new rule: pick the reel, then its editor opens. */
function ReelPicker({ videos, automated }: { videos: Media[]; automated: string[] }) {
  if (!videos.length) return <p className="muted">Aucune vidéo trouvée. Clique sur Actualiser en haut de la page.</p>;
  return (
    <div className="picker">
      {videos.map((v) => (
        <Link key={v.id} href={`/automations/${v.id}`} className="pick">
          <Thumb media={v} size={160} />
          <span className="pick-meta">
            {fmtDate(v.timestamp)} · {v.comments_count ?? 0} commentaire{(v.comments_count ?? 0) > 1 ? "s" : ""}
          </span>
          {automated.includes(v.id) && <span className="badge good pick-badge">A sa règle · Modifier</span>}
        </Link>
      ))}
    </div>
  );
}
