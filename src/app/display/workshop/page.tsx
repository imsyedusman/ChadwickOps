export const dynamic = 'force-dynamic';

import { headers } from "next/headers";
import { notFound } from "next/navigation";
import WorkshopBoard from "@/app/workshop/_components/WorkshopBoard";
import {
    getWorkshopArrivals,
    getWorkshopInProgress,
    getWorkshopDepartures,
    getWorkshopTesting,
    getWorkshopLastUpdatedText,
} from "@/lib/workshop-queries";
import { clientIpFromHeaders, validateDisplayToken, DISPLAY_SCOPE_WORKSHOP } from "@/lib/display-token";

/**
 * Read-only Workshop board for unattended displays (e.g. AbleSign).
 * Access is by a revocable display token (?token=...), validated on EVERY request,
 * including the board's 30s router.refresh(). No session is created or read.
 * Same board component and same query functions as /workshop.
 */
export default async function WorkshopDisplayPage({
    searchParams,
}: {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
    const { token } = await searchParams;
    const h = await headers();

    const result = await validateDisplayToken(token, DISPLAY_SCOPE_WORKSHOP, clientIpFromHeaders(h));
    if (!result.ok) notFound();

    const arrivals = await getWorkshopArrivals();
    const inProgress = await getWorkshopInProgress();
    const departures = await getWorkshopDepartures();
    const testing = await getWorkshopTesting();
    const lastUpdatedText = await getWorkshopLastUpdatedText();

    return (
        <div className="h-screen w-screen overflow-hidden bg-slate-50 p-10 sm:p-10">
            <WorkshopBoard
                arrivals={arrivals}
                inProgress={inProgress}
                departures={departures}
                testing={testing}
                lastUpdatedText={lastUpdatedText}
            />
        </div>
    );
}
