import Link from "next/link";
import { loadAutomations } from "../../data";
import { DeleteButton, PauseButton } from "../../Forms";
import { Icon } from "../../icons";
import { Thumb, fmtDate, reelTitle } from "../../ui";

export default async function AutomationsPage() {
  const { automations } = await loadAutomations();
  const active = automations.filter((a) => a.rule.enabled).length;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Règles</h1>
          <p className="muted">
            {automations.length} au total · {active} active{active > 1 ? "s" : ""}. Chaque règle envoie un DM aux personnes qui commentent un reel.
          </p>
        </div>
        <Link href="/automations/new" className="button primary">
          <Icon name="plus" size={16} />
          Nouvelle règle
        </Link>
      </header>

      <section className="panel">
        {automations.length === 0 ? (
          <p className="muted">
            Aucune règle pour l’instant. <Link href="/automations/new">Choisis un reel à automatiser</Link>.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reel</th>
                  <th>Déclencheur</th>
                  <th>Envoi</th>
                  <th>Statut</th>
                  <th className="num">Commentaires</th>
                  <th className="num">DM</th>
                  <th className="num">Liens</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {automations.map((a) => (
                  <tr key={a.mediaId}>
                    <td>
                      <Link href={`/automations/${a.mediaId}`} className="video-cell">
                        <Thumb media={a.media} size={38} />
                        <div style={{ minWidth: 0 }}>
                          {reelTitle(a.media) && <strong className="item-title" style={{ display: "block", maxWidth: 240 }}>{reelTitle(a.media)}</strong>}
                          <div className={reelTitle(a.media) ? "item-sub" : undefined}>
                            {a.media ? fmtDate(a.media.timestamp) : "Reel supprimé"}
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td className="clip">{a.rule.keywords || <span className="muted">Tous les commentaires</span>}</td>
                    <td>{a.rule.followGate ? "Abonnés uniquement" : "Lien dans le 1er DM"}</td>
                    <td>
                      <span className={`badge ${a.rule.enabled ? "good" : "muted"}`}>{a.rule.enabled ? "Active" : "En pause"}</span>
                    </td>
                    <td className="num">{a.stats.comments}</td>
                    <td className="num">{a.stats.dmsSent}</td>
                    <td className="num">{a.stats.linksDelivered}</td>
                    <td>
                      <div className="actions">
                        <PauseButton mediaId={a.mediaId} enabled={a.rule.enabled} />
                        <Link href={`/automations/${a.mediaId}`} className="button ghost small">
                          <Icon name="edit" size={15} />
                          Modifier
                        </Link>
                        <DeleteButton mediaId={a.mediaId} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
