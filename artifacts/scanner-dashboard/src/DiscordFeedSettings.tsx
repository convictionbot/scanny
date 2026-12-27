import { useState } from "react";
import { LoaderCircle } from "lucide-react";

import { feedChoicePatch, mergeFeedChoice, type Choice, type ChoiceField } from "./discordFeedChoice";
type Feed = Choice & { channels: { id: string; name: string }[]; available: boolean };

export default function DiscordFeedSettings({ guildId }: { guildId: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Feed | null>(null);
  const [choice, setChoice] = useState<Choice>({sharePublicCalls:false,receiveChannelId:null});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const path = `/api/dashboard/communities/discord/${encodeURIComponent(guildId)}/feed`;
  async function request(field?: ChoiceField) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(path, { credentials:"same-origin", ...(field ? {
        method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify(feedChoicePatch(field,choice)),
      } : {}) });
      const json = await response.json() as Feed & {error?:string};
      if (!response.ok) throw new Error(json.error || "Could not load feed settings");
      setData(json); setChoice(draft=>mergeFeedChoice(field,data,draft,json));
      if (field) setMessage(field === "sharePublicCalls" ? "Sharing preference saved." : "Receiving preference saved.");
    } catch(e) { setMessage(e instanceof Error ? e.message : "Feed settings unavailable"); }
    finally { setBusy(false); }
  }
  return <section className="border-t border-scanny-border px-5 py-4 sm:px-6">
    <button type="button" disabled={busy} onClick={() => { setOpen(!open); if (!open) void request(); }} aria-expanded={open}
      className="text-sm font-medium text-scanny-accent">Certified call feed {open ? "−" : "+"}</button>
    {open && <div className="mt-3 space-y-4 text-sm text-scanny-text">
      <p className="text-xs text-scanny-faint">Share future certified calls from public text channels, or receive calls from other opted-in communities. No caller identities, private records or historical replay.</p>
      {busy && <LoaderCircle className="h-4 w-4 animate-spin" aria-label="Loading feed settings"/>}
      {data && <>
        {!data.available && <p className="text-xs text-scanny-faint">Feed delivery is currently disabled by Scanny. Saved consent does not trigger any messages while disabled.</p>}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={choice.sharePublicCalls} disabled={busy} onChange={e=>setChoice({...choice,sharePublicCalls:e.target.checked})}/>
          Share public certified calls
        </label>
        <button type="button" className="rounded-md border border-scanny-accent/40 bg-scanny-accent/15 px-3 py-2 text-scanny-accent"
          disabled={busy || choice.sharePublicCalls === data.sharePublicCalls} onClick={()=>void request("sharePublicCalls")}>Save sharing preference</button>
        <label className="block space-y-2">
          <span>Receive in channel</span>
          <select className="block w-full rounded-md border border-scanny-border bg-scanny-surface-muted p-2 text-scanny-text"
            value={choice.receiveChannelId ?? ""} disabled={busy} onChange={e=>setChoice({...choice,receiveChannelId:e.target.value||null})}>
            <option value="">Off</option>
            {choice.receiveChannelId && !data.channels.some(c=>c.id===choice.receiveChannelId) && <option value={choice.receiveChannelId} disabled>Previously selected channel (unavailable)</option>}
            {data.channels.map(c=><option key={c.id} value={c.id}>#{c.name}</option>)}
          </select>
        </label>
        <button type="button" className="rounded-md border border-scanny-accent/40 bg-scanny-accent/15 px-3 py-2 text-scanny-accent"
          disabled={busy || choice.receiveChannelId === data.receiveChannelId} onClick={()=>void request("receiveChannelId")}>Save receiving preference</button>
      </>}
      {message && <p role="status" className="text-xs">{message}</p>}
      {!data && !busy && <button type="button" className="text-scanny-accent" onClick={()=>void request()}>Retry</button>}
    </div>}
  </section>;
}
