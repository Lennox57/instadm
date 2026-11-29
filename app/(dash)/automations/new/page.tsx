import Link from "next/link";
import { loadVideos } from "../../../data";
import { RefreshVideosButton } from "../../../Forms";
import { RuleForm } from "../../../RuleForm";
import { DEFAULT_RULE } from "@/lib/store";

/** New rule: "Mon prochain reel" by default (prepared in advance); "Un reel spécifique" shows the reel picker inside the form. */
export default async function NewAutomationPage() {
  const { account, videos, videosError, automated } = await loadVideos();

  return (
    <>
      <header className="page-head">
        <div>
          <div className="crumbs">
            <Link href="/automations">Règles</Link> / Nouvelle
          </div>
          <h1>Nouvelle règle</h1>
          <p className="muted">Choisis à quels reels elle s’applique, puis le DM et le lien à envoyer.</p>
        </div>
        <RefreshVideosButton />
      </header>

      {videosError && <p className="err">Impossible de charger tes vidéos. Vérifie IG_ACCESS_TOKEN, puis clique sur Reconnecter.</p>}

      <RuleForm rule={{ ...DEFAULT_RULE, scope: "next" }} username={account.username} videos={videos} automated={automated} />
    </>
  );
}
