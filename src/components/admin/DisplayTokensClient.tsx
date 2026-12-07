"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, Loader2, Plus, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { createDisplayToken, revokeDisplayToken } from "@/app/actions/display-tokens";

interface TokenRow {
  id: number;
  name: string;
  allowedIps: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

const DISPLAY_PATH = "/display/workshop";

function statusOf(t: TokenRow) {
  if (t.revokedAt) return "Revoked";
  if (t.expiresAt && new Date(t.expiresAt) <= new Date()) return "Expired";
  return "Active";
}

export function DisplayTokensClient({ initialTokens }: { initialTokens: TokenRow[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [allowedIps, setAllowedIps] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");
  const [busy, setBusy] = useState(false);
  // The raw URL is held only in this component's memory and shown once.
  const [created, setCreated] = useState<{ name: string; url: string } | null>(null);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Display URL copied");
    } catch {
      toast.error("Copy failed - select the URL and copy it manually");
    }
  }

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await createDisplayToken({
        name,
        allowedIps: allowedIps.trim() || undefined,
        expiresInDays: expiresInDays.trim() ? Number(expiresInDays) : null,
      });
      setCreated({ name, url: `${window.location.origin}${DISPLAY_PATH}?token=${res.token}` });
      setName("");
      setAllowedIps("");
      setExpiresInDays("");
      router.refresh();
    } catch (err) {
      toast.error((err instanceof Error && err.message) || "Failed to create token");
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(t: TokenRow) {
    if (!window.confirm(`Revoke "${t.name}"? The screen using it will stop updating within about 30 seconds.`)) return;
    try {
      await revokeDisplayToken(t.id);
      toast.success("Token revoked");
      router.refresh();
    } catch (err) {
      toast.error((err instanceof Error && err.message) || "Failed to revoke token");
    }
  }

  const input = "w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm";
  const label = "text-[10px] font-bold text-slate-400 uppercase tracking-widest";

  return (
    <div className="space-y-8">
      {created && (
        <div className="p-5 rounded-2xl border border-amber-200 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/20 space-y-3">
          <p className="text-sm font-bold text-amber-800 dark:text-amber-300">
            Display URL for &quot;{created.name}&quot; - copy it now. It cannot be shown again.
          </p>
          <code className="block break-all select-all rounded-lg bg-white/70 dark:bg-black/20 p-3 text-xs font-mono border border-amber-100 dark:border-amber-900/40">
            {created.url}
          </code>
          <div className="flex gap-3">
            <button type="button" onClick={() => copy(created.url)} className="flex items-center gap-2 bg-brand text-white font-bold text-xs uppercase tracking-widest px-4 py-2 rounded-lg">
              <Copy className="h-4 w-4" /> Copy URL
            </button>
            <button type="button" onClick={() => setCreated(null)} className="text-xs font-bold uppercase tracking-widest text-slate-500 px-3">
              Done
            </button>
          </div>
        </div>
      )}

      <form onSubmit={onCreate} className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/60 dark:border-slate-800/60 shadow-sm p-6 grid gap-4 md:grid-cols-4 items-end">
        <div className="space-y-1">
          <label className={label} htmlFor="dt-name">Screen name</label>
          <input id="dt-name" className={input} value={name} onChange={e => setName(e.target.value)} maxLength={100} required placeholder="Workshop TV 1" />
        </div>
        <div className="space-y-1">
          <label className={label} htmlFor="dt-ips">Allowed IPs (optional)</label>
          <input id="dt-ips" className={input} value={allowedIps} onChange={e => setAllowedIps(e.target.value)} placeholder="Blank = any IP" />
        </div>
        <div className="space-y-1">
          <label className={label} htmlFor="dt-exp">Expires in days (optional)</label>
          <input id="dt-exp" className={input} type="number" min={1} max={3650} value={expiresInDays} onChange={e => setExpiresInDays(e.target.value)} placeholder="Never" />
        </div>
        <button type="submit" disabled={busy || !name.trim()} className="flex items-center justify-center gap-2 bg-brand text-white font-bold text-xs uppercase tracking-widest px-4 py-2.5 rounded-lg disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Create token
        </button>
      </form>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/60 dark:border-slate-800/60 shadow-sm overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="bg-slate-50/50 dark:bg-slate-800/30 border-b border-slate-100 dark:border-slate-800">
              {["Name", "Status", "IP allowlist", "Created", "Expires", "Last used", ""].map(h => (
                <th key={h} className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {initialTokens.length === 0 && (
              <tr><td colSpan={7} className="px-6 py-10 text-center text-xs italic text-slate-400">No display tokens yet.</td></tr>
            )}
            {initialTokens.map(t => {
              const status = statusOf(t);
              return (
                <tr key={t.id}>
                  <td className="px-6 py-4 text-sm font-bold text-slate-800 dark:text-slate-200">{t.name}</td>
                  <td className="px-6 py-4 text-xs font-bold uppercase">{status}</td>
                  <td className="px-6 py-4 text-xs font-mono text-slate-500">{t.allowedIps || "Any"}</td>
                  <td className="px-6 py-4 text-xs text-slate-500 tabular-nums">{format(new Date(t.createdAt), "dd MMM yyyy")}</td>
                  <td className="px-6 py-4 text-xs text-slate-500 tabular-nums">{t.expiresAt ? format(new Date(t.expiresAt), "dd MMM yyyy") : "Never"}</td>
                  <td className="px-6 py-4 text-xs text-slate-500 tabular-nums">{t.lastUsedAt ? format(new Date(t.lastUsedAt), "dd MMM yyyy HH:mm") : "Never"}</td>
                  <td className="px-6 py-4 text-right">
                    {status === "Active" && (
                      <button type="button" onClick={() => onRevoke(t)} className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-red-500 hover:text-red-600">
                        <ShieldOff className="h-4 w-4" /> Revoke
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
