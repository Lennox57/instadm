// First-DM wordings used with SIMPLECHAT_HARDENED when a rule has too few of its own. Generic on purpose: no link,
// no topic, and they all point at the opt-in button. {username} is replaced like in the rules' own messages.
export const DM_VARIANTS = [
  "Salut {username} ! Merci pour ton commentaire 🙌 Tu veux recevoir le lien ? Appuie sur le bouton 👇",
  "Hello {username} 👋 Merci d'avoir commenté ! Je t'envoie le lien ? Appuie juste en dessous 👇",
  "Hey {username}, j'ai bien vu ton commentaire 😊 Le lien t'attend, appuie sur le bouton pour le recevoir 👇",
  "Coucou {username} ! Ça me fait plaisir que ça t'intéresse 🙏 Un appui sur le bouton et je t'envoie le lien",
  "Merci {username} pour ton message sous le reel ✨ Tu veux le lien ? C'est juste là 👇",
];

export const MIN_VARIANTS = 3;
export const MAX_POOL = 5;

/**
 * The wordings to draw from for a rule. A rule with 3 or more of its own (dashboard) keeps exactly those; one with
 * fewer is completed from DM_VARIANTS, up to 5 different messages.
 */
export function dmPool(own: string[]) {
  const mine = own.map((v) => v.trim()).filter(Boolean);
  if (mine.length >= MIN_VARIANTS) return mine;
  return [...new Set([...mine, ...DM_VARIANTS])].slice(0, MAX_POOL);
}
