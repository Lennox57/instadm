"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { connect, login, refreshVideoList, removeAutomation, toggleAutomation, type FormState } from "./actions";
import { Icon, type IconName } from "./icons";

export const Spinner = () => <span className="spinner" aria-hidden="true" />;

/** Shows a confirmation for ~3s after each success; keyed on `at` so every new success replays the animation. */
export const Toast = ({ state, message }: { state: FormState; message: string }) =>
  state.ok && state.at ? (
    <div key={state.at} className="toast" role="status">
      ✓ {message}
    </div>
  ) : null;

/** Submit button that spins and locks while its form's action runs, so a slow request can't be sent twice. */
export function SubmitButton({
  label,
  busy,
  icon,
  className,
  pending: forced,
}: {
  label: string;
  busy: string;
  icon?: IconName;
  className?: string;
  pending?: boolean;
}) {
  const status = useFormStatus();
  const pending = forced ?? status.pending;
  return (
    <button type="submit" className={className} disabled={pending} aria-busy={pending}>
      {pending ? <Spinner /> : icon && <Icon name={icon} size={15} />}
      {pending ? busy : label}
    </button>
  );
}

export function LoginForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(login, {});
  return (
    <form action={action} className="login">
      <label>
        Mot de passe
        <input type="password" name="password" autoComplete="current-password" required autoFocus />
      </label>
      <SubmitButton label="Se connecter" busy="Vérification…" pending={pending} />
      {state.error && <p role="alert" className="err">{state.error}</p>}
    </form>
  );
}

export function ConnectButton({ label, subtle }: { label: string; subtle?: boolean }) {
  const [state, action, pending] = useActionState<FormState>(connect, {});
  return (
    <form action={action} className="row">
      <SubmitButton label={label} busy="Connexion…" className={subtle ? "button ghost small" : undefined} pending={pending} />
      {state.error && <span role="alert" className="err">{state.error}</span>}
      <Toast state={state} message="Instagram connecté" />
    </form>
  );
}

export function RefreshVideosButton() {
  return (
    <form action={refreshVideoList}>
      <SubmitButton label="Actualiser" busy="Actualisation…" icon="refresh" className="button ghost small" />
    </form>
  );
}

export function DeleteButton({ mediaId }: { mediaId: string }) {
  return (
    <form
      action={removeAutomation.bind(null, mediaId)}
      onSubmit={(e) => {
        if (!confirm("Supprimer cette règle et ses statistiques ? Les personnes qui commentent ne recevront plus de DM.")) e.preventDefault();
      }}
    >
      <SubmitButton label="Supprimer" busy="Suppression…" icon="trash" className="button danger small" />
    </form>
  );
}

export function PauseButton({ mediaId, enabled }: { mediaId: string; enabled: boolean }) {
  const [state, action] = useActionState<FormState>(async () => {
    await toggleAutomation(mediaId);
    return { ok: true, at: Date.now() };
  }, {});
  return (
    <form action={action}>
      <SubmitButton
        label={enabled ? "Mettre en pause" : "Réactiver"}
        busy={enabled ? "Mise en pause…" : "Réactivation…"}
        icon={enabled ? "pause" : "play"}
        className="button ghost small"
      />
      {/* `enabled` is already the new value once the page re-renders after the action. */}
      <Toast state={state} message={enabled ? "Règle réactivée" : "Règle mise en pause"} />
    </form>
  );
}
