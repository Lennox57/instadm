"use client";

import { useActionState, useState } from "react";
import { saveRule, type FormState } from "./actions";
import { SubmitButton, Toast } from "./Forms";
import { VariantList } from "./VariantList";
import type { Rule } from "@/lib/store";

export function RuleForm({ mediaId, rule, username }: { mediaId: string; rule: Rule; username: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveRule, {});
  // Mirrors the fields the preview shows; inputs stay uncontrolled so React's post-submit reset keeps working.
  const [draft, setDraft] = useState(rule);
  const set = (k: keyof Rule) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setDraft((d) => ({ ...d, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));

  return (
    <div className="editor">
      <form action={action} className="rule panel">
        <input type="hidden" name="mediaId" value={mediaId} />

        <label className="toggle">
          <input type="checkbox" name="enabled" defaultChecked={rule.enabled} />
          Active : envoyer un DM aux personnes qui commentent ce reel
        </label>

        <label>
          Mots-clés déclencheurs <span className="hint">Séparés par des virgules. Laisse vide pour répondre à tous les commentaires.</span>
          <input name="keywords" defaultValue={rule.keywords} onChange={set("keywords")} placeholder="lien, prix, info" />
        </label>

        <VariantList
          name="dmMessages"
          legend="Premier DM"
          hint={"{username} est remplacé par son pseudo."}
          values={rule.dmMessages}
          onChange={(dmMessages) => setDraft((d) => ({ ...d, dmMessages }))}
        />

        <label>
          Message avec le lien <span className="hint">Ce que tu as promis dans le reel.</span>
          <textarea name="linkMessage" rows={3} defaultValue={rule.linkMessage} onChange={set("linkMessage")} placeholder="Et voilà : https://..." />
        </label>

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
      </form>

      <Preview rule={draft} username={username} />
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
  const link = rule.linkMessage.trim() || "Ton lien apparaît ici";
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
      {rule.followGate ? (
        <>
          <div className="msg them">{greeting}</div>
          <span className="quick">Envoie-moi le lien</span>
          <div className="msg me">Envoie-moi le lien</div>
          <div className="msg them">{rule.followText}</div>
          <span className="quick">Je suis abonné ✅</span>
          <div className="phone-note">après abonnement et clic</div>
          <div className="msg them">{link}</div>
        </>
      ) : (
        <div className="msg them">{[greeting, link].filter(Boolean).join("\n\n")}</div>
      )}
    </aside>
  );
}
