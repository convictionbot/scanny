import { useEffect, useMemo, useState } from "react";
import { Search, ArrowUpRight, ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { callerProfileHref } from "./callerProfileLinks";
import { DIRECTORY_QUERY_MAX, directoryPage, directoryPlatform, normalizeDirectoryQuery, searchCallerProfiles, type DirectoryEntry } from "./callerDirectorySearch";

export default function CallerDirectorySearch({ entries, query, setQuery, loading, error, refreshing, onRetry }: {
  entries: DirectoryEntry[];
  query: string;
  setQuery: (value: string) => void;
  loading: boolean;
  error: boolean;
  refreshing: boolean;
  onRetry: () => void;
}) {
  const normalized = normalizeDirectoryQuery(query);
  const [debounced, setDebounced] = useState(normalized);
  const [requestedPage, setRequestedPage] = useState(1);
  useEffect(() => {
    setRequestedPage(1);
    const timer = window.setTimeout(() => setDebounced(normalized), 150);
    return () => window.clearTimeout(timer);
  }, [normalized]);
  const waiting = debounced !== normalized;
  const matches = useMemo(() => !error && !loading && !waiting ? searchCallerProfiles(entries, debounced) : [],
    [entries, debounced, waiting, loading, error]);
  const { page, totalPages, rows } = directoryPage(matches, requestedPage);
  return <section className="scanny-panel rounded-2xl p-4 sm:p-5" id="caller-directory-search" aria-labelledby="caller-search-title" data-testid="caller-directory-search">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id="caller-search-title" className="scanny-display text-lg font-semibold text-scanny-text">Find a caller</h2>
        <p className="mt-1 text-xs text-scanny-muted">Search usernames or display names across Discord and Telegram. Each result is one exact community profile.</p>
      </div>
      <button type="button" className="scanny-btn min-h-10" onClick={onRetry} disabled={loading || refreshing} aria-label="Refresh caller directory"><RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />Refresh directory</button>
    </div>
    <label htmlFor="caller-directory-query" className="sr-only">Search callers by username or display name</label>
    <div className="mt-3 flex items-center gap-2 rounded-xl border border-scanny-border bg-scanny-surface-muted px-3 focus-within:border-scanny-cyan">
      <Search className="h-4 w-4 shrink-0 text-scanny-muted" aria-hidden="true" />
      <input id="caller-directory-query" data-testid="input-caller-directory-search" type="search" placeholder="@username or display name" autoComplete="off"
        className="min-h-11 min-w-0 flex-1 bg-transparent text-sm text-scanny-text outline-none"
        value={query} maxLength={DIRECTORY_QUERY_MAX} onChange={e => setQuery(e.target.value)}
        disabled={loading || error} />
      {!!query && <button type="button" className="scanny-btn min-h-9 min-w-9 p-2" onClick={() => setQuery("")} aria-label="Clear caller search"><X className="h-4 w-4" /></button>}
    </div>
    {error ? <p className="mt-3 text-xs text-scanny-amber" role="alert">Caller directory unavailable. Refresh to search current authorized profiles.</p> :
      loading ? <p className="mt-3 text-xs text-scanny-muted" role="status">Loading caller directory…</p> :
      !normalized ? <p className="mt-3 text-xs text-scanny-muted">{entries.length.toLocaleString()} community profiles available to search.</p> :
      waiting ? <p className="mt-3 text-xs text-scanny-muted" role="status">Searching caller directory…</p> :
      <div className="mt-3">
        <p className="text-xs text-scanny-muted" role="status" data-testid="caller-search-result-count">{matches.length.toLocaleString()} matching {matches.length === 1 ? "profile" : "profiles"}</p>
        {rows.length ? <div className="mt-2 divide-y divide-scanny-border rounded-xl border border-scanny-border" data-testid="caller-search-results">
          {rows.map(({caller}) => <a key={caller.id} href={callerProfileHref(caller.id)!} data-testid={`caller-search-profile-${caller.id}`}
            onClick={event => {
              // A same-hash link emits no hashchange. Reopen the exact loaded
              // detail after scrolling back to search; leave modified/new-tab
              // clicks and ordinary different-profile navigation alone.
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
                  window.location.hash !== `#caller-${caller.id}`) return;
              const detail = document.getElementById("caller-profile-detail");
              if (detail?.dataset.profileId !== String(caller.id)) return;
              event.preventDefault();
              detail.scrollIntoView({ block: "start", behavior: "auto" });
            }}
            className="flex min-w-0 items-start justify-between gap-3 px-3 py-3 hover:bg-scanny-surface-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-scanny-cyan">
              <div className="min-w-0">
                <p className="break-words font-semibold text-scanny-text">{caller.displayName || caller.username}</p>
                <p className="mt-1 break-all text-xs text-scanny-muted">@{caller.username.replace(/^@+/, "")} · {directoryPlatform(caller.discordUserId)}</p>
                <p className="mt-1 break-all font-mono text-[11px] text-scanny-muted">Community {caller.guildId} · Profile #{caller.id}</p>
                <p className="mt-1 break-all font-mono text-[11px] text-scanny-muted">Account {caller.discordUserId}</p>
              </div>
              <span className="flex shrink-0 items-center gap-1 pt-0.5 text-xs font-semibold text-scanny-cyan">View profile <ArrowUpRight className="h-3.5 w-3.5" /></span>
            </a>)}
        </div> : <p className="mt-2 rounded-xl border border-dashed border-scanny-border p-4 text-center text-sm text-scanny-muted">No matching caller profiles. Try another name or refresh the directory.</p>}
        {totalPages > 1 && <nav className="mt-3 flex flex-wrap items-center justify-between gap-2" aria-label="Caller search result pages">
          <button type="button" className="scanny-btn min-h-10" onClick={() => setRequestedPage(page - 1)} disabled={page === 1}><ChevronLeft className="h-4 w-4" />Previous</button>
          <span className="text-xs text-scanny-muted">Page {page} of {totalPages}</span>
          <button type="button" className="scanny-btn min-h-10" onClick={() => setRequestedPage(page + 1)} disabled={page === totalPages}>Next <ChevronRight className="h-4 w-4" /></button>
        </nav>}
      </div>}
  </section>;
}
