import Link from "next/link";
import { redirect } from "next/navigation";
import { logout } from "../actions";
import { ConnectButton } from "../Forms";
import { Icon } from "../icons";
import { Nav } from "../Nav";
import { currentAccount } from "../data";
import { isLoggedIn } from "@/lib/session";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  if (!(await isLoggedIn())) redirect("/login");

  const account = await currentAccount();
  if (!account) {
    return (
      <main className="center">
        <div className="panel narrow">
          <h1>Connecter Instagram</h1>
          <p className="muted">Lit le compte associé à IG_ACCESS_TOKEN et l’abonne aux webhooks.</p>
          <ConnectButton label="Connecter Instagram" />
        </div>
      </main>
    );
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link href="/" className="brand">
          <span className="logo">
            <Icon name="send" size={17} />
          </span>
          InstaAutoDM
        </Link>
        <Nav />
        <div className="side-card">
          <span className="avatar">{account.username[0]?.toUpperCase()}</span>
          <a href={`https://instagram.com/${account.username}`} target="_blank" rel="noreferrer">
            <strong>@{account.username}</strong>
          </a>
          <span className="badge good">Connecté</span>
          <ConnectButton label="Reconnecter" subtle />
        </div>
        <div className="side-links">
          <form action={logout}>
            <button className="nav">
              <Icon name="logout" />
              Se déconnecter
            </button>
          </form>
        </div>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}
