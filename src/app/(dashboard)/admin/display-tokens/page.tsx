export const dynamic = "force-dynamic";

import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, Monitor } from "lucide-react";
import { validateSession, hasRole } from "@/lib/auth-helpers";
import { listDisplayTokens } from "@/app/actions/display-tokens";
import { DisplayTokensClient } from "@/components/admin/DisplayTokensClient";

export default async function DisplayTokensPage() {
  const session = await validateSession();
  if (!session || !hasRole(session, "admin")) {
    redirect("/login");
  }

  const tokens = await listDisplayTokens();

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div className="flex flex-col gap-4">
        <Link
          href="/admin"
          className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-slate-400 hover:text-brand transition-colors w-fit"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to System Administration
        </Link>
        <div className="flex items-center gap-3">
          <div className="p-2 bg-brand/10 rounded-xl text-brand">
            <Monitor className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white">Display Tokens</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 font-medium">
              Read-only links for unattended Workshop screens (e.g. AbleSign). Each can be revoked individually.
            </p>
          </div>
        </div>
      </div>

      <DisplayTokensClient initialTokens={tokens} />
    </div>
  );
}
