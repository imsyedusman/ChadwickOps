import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { auth } from "@/auth";

/**
 * The ONLY route that bypasses session auth: the token-protected Workshop display.
 * Exact pathname equality (no prefix, no wildcard): `/display/workshop/x`,
 * `/display/workshop2`, `/display` etc. all remain behind the normal login.
 * The page validates its own display token on every request.
 */
const DISPLAY_ROUTE_PATHNAME = "/display/workshop";

export function proxy(req: NextRequest, event: NextFetchEvent) {
  if (req.nextUrl.pathname === DISPLAY_ROUTE_PATHNAME) {
    const res = NextResponse.next();
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  }
  return (auth as unknown as (r: NextRequest, e: NextFetchEvent) => Promise<Response> | Response)(req, event);
}

export const config = {
  // Protect all operational page routes but bypass APIs, static assets, images, and login
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|login).*)"],
};
