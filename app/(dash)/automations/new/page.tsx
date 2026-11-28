import Link from "next/link";
import { loadVideos } from "../../../data";
import { RefreshVideosButton } from "../../../Forms";
import { Thumb, fmtDate } from "../../../ui";

export default async function NewAutomationPage() {
  const { videos, videosError, automated } = await loadVideos();

  return (
    <>
      <header className="page-head">
        <div>
          <div className="crumbs">
            <Link href="/automations">Règles</Link> / Nouvelle
          </div>
          <h1>Choisis un reel</h1>
          <p className="muted">Étape 1 sur 2 : choisis le reel dont les commentateurs recevront ton lien.</p>
        </div>
        <RefreshVideosButton />
      </header>

      {videosError && <p className="err">Impossible de charger tes vidéos. Vérifie IG_ACCESS_TOKEN, puis clique sur Reconnecter.</p>}
      {!videosError && videos.length === 0 && <p className="muted">Aucune vidéo trouvée sur ce compte.</p>}

      <div className="picker">
        {videos.map((v) => (
          <Link key={v.id} href={`/automations/${v.id}`} className="pick">
            <Thumb media={v} size={160} />
            <span className="pick-meta">
              {fmtDate(v.timestamp)} · {v.comments_count ?? 0} commentaire{(v.comments_count ?? 0) > 1 ? "s" : ""}
            </span>
            {automated.has(v.id) && <span className="badge good pick-badge">Automatisé · Modifier</span>}
          </Link>
        ))}
      </div>
    </>
  );
}
