import Link from "next/link";
import { notFound } from "next/navigation";
import { loadAutomation } from "../../../data";
import { DeleteButton, PauseButton } from "../../../Forms";
import { Icon } from "../../../icons";
import { RuleForm } from "../../../RuleForm";
import { Avatar, ScopeBadge, Stat, StatusBadge, Thumb, ago, fmtDate } from "../../../ui";
import { DEFAULT_RULE } from "@/lib/store";
import { isGlobalKey, isRuleKey, variantStats, type DmEvent } from "@/lib/util";

// The [mediaId] segment is a rule key: a reel's media id (its own rule, or a new one from the picker) or a global
// rule's "g…" key. New global rules are created from /automations/new.
export default async function AutomationPage({ params }: PageProps<"/automations/[mediaId]">) {
  const { mediaId: key } = await params;
  if (!isRuleKey(key)) notFound();
  const global = isGlobalKey(key);

  const { account, rule, events, stats, media } = await loadAutomation(key);
  if (global && !rule) notFound();
  const mediaId = global ? undefined : key;
  const existing = rule ? { rule } : undefined;
  const people = stats?.rows.length ?? 0;

  return (
    <>
      <header className="page-head">
        <div className="video-cell">
          {(!global || media) && <Thumb media={media} size={60} />}
          <div>
            <div className="crumbs">
              <Link href="/automations">Règles</Link> / {existing ? "Modifier" : "Nouvelle"}
            </div>
            <h1>
              {global
                ? rule?.scope === "next"
                  ? media ? `Prochain reel : reel du ${fmtDate(media.timestamp)}` : "Mon prochain reel"
                  : rule?.scope === "future" ? "Tous mes futurs reels" : "Tous mes reels"
                : media ? `Reel du ${fmtDate(media.timestamp)}` : `Reel ${key}`}
            </h1>
            {rule && <ScopeBadge rule={rule} />}
            {global && media && (
              <a href={media.permalink} target="_blank" rel="noreferrer" className="item-sub">
                {" "}Voir sur Instagram <Icon name="external" size={12} />
              </a>
            )}
            {global && rule?.scope === "next" && !media && <div className="item-sub">En attente de ton prochain reel</div>}
            {media && (
              <a href={media.permalink} target="_blank" rel="noreferrer" className="item-sub">
                Voir sur Instagram <Icon name="external" size={12} />
              </a>
            )}
          </div>
        </div>
        {existing && (
          <div className="actions">
            <span className={`badge ${existing.rule.enabled ? "good" : "muted"}`}>{existing.rule.enabled ? "Active" : "En pause"}</span>
            <PauseButton mediaId={key} enabled={existing.rule.enabled} />
            <DeleteButton mediaId={key} />
          </div>
        )}
      </header>

      {stats && (
        <section className="stat-strip">
          <Stat icon="chat" label="Commentaires" value={stats.comments} />
          <Stat icon="send" label="DM envoyés" value={stats.dmsSent} />
          <Stat icon="link" label="Liens envoyés" value={stats.linksDelivered} />
          <Stat icon="trend" label="Conversion" value={people ? `${Math.round((stats.linksDelivered / people) * 100)}%` : "–"} />
        </section>
      )}

      <section>
        <div className="panel-head">
          <h2>{existing ? "Réglages" : "Configurer le DM"}</h2>
        </div>
        <RuleForm ruleKey={rule ? key : undefined} mediaId={mediaId} rule={rule ?? { ...DEFAULT_RULE, scope: "reel" }} username={account.username} boundMedia={global ? media : undefined} />
      </section>

      {rule && <VariantStats dmMessages={rule.dmMessages} publicReplies={rule.publicReplies} events={events} />}

      {existing && (
        <section className="panel">
          <div className="panel-head">
            <h2>Commentateurs</h2>
            {people > 0 && (
              <a href={`/api/export/${key}`} className="button ghost small" download>
                <Icon name="download" size={15} />
                Exporter en CSV
              </a>
            )}
          </div>
          {!stats || people === 0 ? (
            <p className="muted">Aucun commentaire pour l’instant. Chaque nouveau commentaire {global ? "couvert par cette règle" : "sur ce reel"} apparaîtra ici avec ce que le bot a envoyé.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Commentateur</th>
                    <th>Commentaire</th>
                    <th>Statut</th>
                    <th>Quand</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.rows.map((r) => (
                    <tr key={r.igsid}>
                      <td>
                        <div className="video-cell">
                          <Avatar name={r.username} small />
                          {r.username ? (
                            <a href={`https://instagram.com/${r.username}`} target="_blank" rel="noreferrer">
                              @{r.username}
                            </a>
                          ) : (
                            "–"
                          )}
                        </div>
                      </td>
                      <td className="clip">{r.text || "–"}</td>
                      <td>
                        <StatusBadge status={r.status} />
                      </td>
                      <td className="muted">{ago(r.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}

/** How many times each variant went out, to check the random pick is even and spot a variant that converts worse. */
function VariantStats({ dmMessages, publicReplies, events }: { dmMessages: string[]; publicReplies: string[]; events: DmEvent[] }) {
  const tables = [
    { title: "Premier DM", stats: variantStats(dmMessages, events, "dm"), linked: true },
    { title: "Réponse publique", stats: variantStats(publicReplies, events, "reply"), linked: false },
  ].filter((t) => t.stats.rows.length > 1 || t.stats.other > 0);
  if (!tables.length) return null;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Variantes</h2>
      </div>
      {tables.map(({ title, stats, linked }) => (
        <div key={title} className="table-wrap variant-stats">
          <table>
            <thead>
              <tr>
                <th>{title}</th>
                <th className="num">Envois</th>
                <th>Part</th>
                {linked && <th className="num">Lien reçu</th>}
              </tr>
            </thead>
            <tbody>
              {stats.rows.map((r, i) => (
                <tr key={i}>
                  <td className="text" title={r.text}>{r.text}</td>
                  <td className="num">{r.sent}</td>
                  <td>
                    <div className="meter" title={`${r.share} % des envois`}>
                      <span style={{ width: `${r.share}%` }} />
                    </div>
                  </td>
                  {linked && <td className="num">{r.sent ? `${Math.round(((r.linked ?? 0) / r.sent) * 100)} %` : "–"}</td>}
                </tr>
              ))}
              {stats.other > 0 && (
                <tr>
                  <td className="text muted">Anciennes variantes (modifiées ou supprimées)</td>
                  <td className="num">{stats.other}</td>
                  <td />
                  {linked && <td />}
                </tr>
              )}
            </tbody>
          </table>
          {stats.total === 0 && <p className="muted">Aucun envoi pour l’instant.</p>}
        </div>
      ))}
    </section>
  );
}
