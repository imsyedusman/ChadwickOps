"use server";

import { revalidatePath } from "next/cache";
import { validateSession, hasRole } from "@/lib/auth-helpers";
import {
  createDisplayTokenRecord,
  listDisplayTokenRecords,
  revokeDisplayTokenRecord,
} from "@/lib/display-token";

// Administrator-only. Role is always re-read from the database by validateSession.
async function checkAdminAuth() {
  const session = await validateSession();
  if (!session || !hasRole(session, "admin")) {
    throw new Error("Unauthorized. Administrator role required.");
  }
  return session;
}

export async function listDisplayTokens() {
  await checkAdminAuth();
  return listDisplayTokenRecords();
}

/** The raw token is returned exactly once, here. It cannot be retrieved later. */
export async function createDisplayToken(data: { name: string; allowedIps?: string; expiresInDays?: number | null }) {
  const session = await checkAdminAuth();

  let expiresAt: Date | null = null;
  if (data.expiresInDays != null) {
    const days = Number(data.expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Expiry must be 1-3650 days.");
    expiresAt = new Date(Date.now() + days * 86_400_000);
  }

  const created = await createDisplayTokenRecord({
    name: String(data.name ?? ""),
    createdBy: Number(session.user.id),
    allowedIps: data.allowedIps ? String(data.allowedIps) : null,
    expiresAt,
  });
  revalidatePath("/admin/display-tokens");
  return { id: created.id, token: created.token };
}

export async function revokeDisplayToken(id: number) {
  await checkAdminAuth();
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid token id.");
  await revokeDisplayTokenRecord(id);
  revalidatePath("/admin/display-tokens");
}
