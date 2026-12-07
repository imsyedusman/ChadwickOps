"use client";

import { useEffect } from "react";

/**
 * Shown instead of the board when access is denied or the data layer hiccups.
 * Reloads the page after a delay so an unattended screen recovers by itself
 * (a revoked token keeps getting a 404; a transient fault self-heals).
 */
export default function AutoReload({ title, seconds = 60 }: { title: string; seconds?: number }) {
  useEffect(() => {
    const t = setTimeout(() => window.location.reload(), seconds * 1000);
    return () => clearTimeout(t);
  }, [seconds]);

  return (
    <div className="h-screen w-screen flex items-center justify-center bg-slate-50 text-slate-400">
      <p className="text-lg font-bold uppercase tracking-widest">{title}</p>
    </div>
  );
}
