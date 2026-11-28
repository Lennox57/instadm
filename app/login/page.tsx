import { redirect } from "next/navigation";
import { LoginForm } from "../Forms";
import { isLoggedIn } from "@/lib/session";

export default async function LoginPage() {
  if (await isLoggedIn()) redirect("/");
  return (
    <main className="center">
      <div className="panel narrow">
        <h1>InstaAutoDM</h1>
        <p className="muted">Envoie automatiquement en DM les liens promis aux personnes qui commentent tes reels.</p>
        <LoginForm />
      </div>
    </main>
  );
}
