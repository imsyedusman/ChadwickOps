'use server';

import { requireSession } from '@/lib/auth-helpers';
import * as queries from '@/lib/workshop-queries';

// Session-gated server actions. The query logic lives in `@/lib/workshop-queries`
// (server-only, no auth) so the token-protected display route can share it.

export async function getWorkshopArrivals() {
  await requireSession();
  return queries.getWorkshopArrivals();
}

export async function getWorkshopInProgress() {
  await requireSession();
  return queries.getWorkshopInProgress();
}

export async function getWorkshopDepartures() {
  await requireSession();
  return queries.getWorkshopDepartures();
}

export async function getWorkshopTesting() {
  await requireSession();
  return queries.getWorkshopTesting();
}
