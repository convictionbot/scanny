type SiteLocation = Pick<Location, "pathname" | "search" | "hash">;

// Route selection only. Session checks still gate every workspace render.
export function isWorkspaceRoute({ pathname, search, hash }: SiteLocation): boolean {
  const route = pathname.replace(/\/+$/, "");
  const params = new URLSearchParams(search);
  return route === "/dashboard" || route === "/login" || hash === "#scan-cards"
    || params.has("discord_error") || params.has("discord_signed_in");
}

export function signedInDestination({ pathname, hash, search }: SiteLocation): string | null {
  const query = new URLSearchParams(search);
  if (pathname.replace(/\/+$/, "") !== "/login" && !query.has("discord_signed_in")
      && !query.has("discord_error") && hash !== "#scan-cards") return null;
  return hash === "#scan-cards" ? "/dashboard#scan-cards" : "/dashboard";
}

// OAuth redirects do not carry the original fragment. Only remember the
// built-in scan-card tab in this tab, never a user-provided return URL.
const pendingCards = "scanny-discord-scan-cards";

export function rememberDiscordTab() {
  try {
    if (window.location.hash === "#scan-cards") sessionStorage.setItem(pendingCards, "1");
    else sessionStorage.removeItem(pendingCards);
  } catch {
    // Storage is optional for sign-in.
  }
}

export function restoreDiscordTab() {
  const { pathname, search, hash } = window.location;
  const params = new URLSearchParams(search);
  if (!params.has("discord_signed_in") && !params.has("discord_error")) return;
  try {
    const cards = sessionStorage.getItem(pendingCards) === "1";
    sessionStorage.removeItem(pendingCards);
    if (cards && !hash) window.history.replaceState(null, "", pathname + search + "#scan-cards");
  } catch {
    // Continue to the regular dashboard when storage is unavailable.
  }
}
