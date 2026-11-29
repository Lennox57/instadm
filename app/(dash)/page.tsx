import Link from "next/link";
import { loadAutomations } from "../data";
import { Icon } from "../icons";
import { AreaChart, Avatar, ScopeBadge, Stat, StatusBadge, Thumb, ago, deliveryLabel, fmtDate, reelTitle } from "../ui";
import { isGlobalKey } from "@/lib/util";
import { change, daily } from "@/lib/util";

export default async function Home() {
  const { account, automations } = await loadAutomations();

  const events = automations.flatMap((a) => a.events);
  const twoWeeks = daily(events, 14);
  const [lastWeek, thisWeek] = [twoWeeks.slice(0, 7), twoWeeks.slice(7)];
  const total = (days: typeof twoWeeks, k: "comments" | "dms") => days.reduce((n, d) => n + d[k], 0);

  const comments = automations.reduce((n, a) => n + a.stats.comments, 0);
  const dms = automations.reduce((n, a) => n + a.stats.dmsSent, 0);
  const links = automations.reduce((n, a) => n + a.stats.linksDelivered, 0);
  const people = automations.reduce((n, a) => n + a.stats.rows.length, 0);
  const active = automations.filter((a) => a.rule.enabled).length;

  const top = [...automations]
    .sort((a, b) => b.stats.linksDelivered - a.stats.linksDelivered || b.stats.comments - a.stats.comments)
    .slice(0, 5);
  const recent = automations
    .flatMap((a) => a.stats.rows.map((r) => ({ ...r, key: a.key })))
    .sort((a, b) => b.at - a.at)
    .slice(0, 6);

  return (
    <div className="home">
      <div className="home-main">
        <header className="page-head">
          <div>
            <h1>Bonjour, {account.username}</h1>
            <p className="muted">
              {active ? `${active} règle${active > 1 ? "s envoient" : " envoie"} tes liens.` : "Crée une règle pour commencer à envoyer tes liens."}
            </p>
          </div>
          <span className="chip">
            {fmtDate(new Date(), { day: "numeric", month: "short", year: "numeric" })}
            <Icon name="calendar" size={16} />
          </span>
        </header>

        <section className="stat-strip">
          <Stat icon="chat" label="Commentaires" value={comments} delta={change(total(thisWeek, "comments"), total(lastWeek, "comments"))} />
          <Stat icon="send" label="DM envoyés" value={dms} delta={change(total(thisWeek, "dms"), total(lastWeek, "dms"))} />
          <Stat icon="link" label="Liens envoyés" value={links} />
          <Stat icon="trend" label="Conversion" value={people ? `${Math.round((links / people) * 100)}%` : "–"} />
        </section>

        <section className="panel flat">
          <div className="panel-head">
            <h2>Performances</h2>
            <div className="legend">
              <span><i style={{ background: "var(--accent-2)" }} />Commentaires</span>
              <span><i style={{ background: "var(--accent)" }} />DM envoyés</span>
              <span className="chip">7 derniers jours</span>
            </div>
          </div>
          <AreaChart days={thisWeek} />
        </section>

        <section className="panel flat">
          <div className="panel-head">
            <h2>Meilleures règles</h2>
            <Link href="/automations" className="button ghost small">
              Tout voir
            </Link>
          </div>
          {top.length === 0 ? (
            <p className="muted">
              Aucune règle pour l’instant. <Link href="/automations/new">Crée ta première règle</Link>.
            </p>
          ) : (
            <div className="list">
              {top.map((a) => {
                const rate = a.stats.rows.length ? Math.round((a.stats.linksDelivered / a.stats.rows.length) * 100) : 0;
                return (
                  <Link key={a.key} href={`/automations/${a.key}`} className="item">
                    {isGlobalKey(a.key) && !a.media ? <ScopeBadge rule={a.rule} /> : <Thumb media={a.media} size={40} />}
                    <div style={{ minWidth: 0 }}>
                      {reelTitle(a.media) && <div className="item-title">{reelTitle(a.media)}</div>}
                      <div className={reelTitle(a.media) ? "item-trigger" : "item-title"}>{a.rule.keywords ? `“${a.rule.keywords}”` : "Tous les commentaires"}</div>
                      <div className="item-sub">
                        {a.media ? fmtDate(a.media.timestamp) : isGlobalKey(a.key) ? ({ next: "Prochain reel (en attente)", future: "Futurs reels", all: "Tous les reels", reel: "" })[a.rule.scope ?? "reel"] : "Vidéo supprimée"} ·{" "}
                        {deliveryLabel(a.rule)}
                      </div>
                    </div>
                    <span className={`badge ${a.rule.enabled ? "good" : "muted"}`}>{a.rule.enabled ? "Active" : "En pause"}</span>
                    <span className="num hide-sm">{a.stats.linksDelivered} liens</span>
                    <div className="meter hide-sm" title={`${rate} % des commentateurs ont reçu le lien`}>
                      <span style={{ width: `${rate}%` }} />
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <aside className="aside">
        <div className="aside-title">Activité</div>
        {recent.length === 0 ? (
          <p className="muted" style={{ textAlign: "center" }}>
            Les nouveaux commentaires sur tes reels automatisés apparaissent ici.
          </p>
        ) : (
          <div className="feed">
            {recent.map((r) => (
              <div key={`${r.key}-${r.igsid}`} className="feed-item">
                <Avatar name={r.username} small />
                <div style={{ minWidth: 0 }}>
                  <div className="feed-top">
                    <span>{r.username ? `@${r.username}` : "Quelqu’un"}</span>
                    <time>{ago(r.at)}</time>
                  </div>
                  <Link href={`/automations/${r.key}`} className="item-sub">
                    a commenté ton reel
                  </Link>
                  {r.text && <div className="bubble">{r.text}</div>}
                  <div style={{ marginTop: 8 }}>
                    <StatusBadge status={r.status} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </aside>
    </div>
  );
}
