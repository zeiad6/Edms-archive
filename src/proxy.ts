import crypto from "node:crypto";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { API_CONTEXT_HEADER, LOGIN_CONTEXT_HEADER, SESSION_COOKIE, SESSION_COOKIE_OPTIONS, verifySession } from "@/lib/session";

function hasValidLoopbackToken(request: NextRequest): boolean {
  const expected = process.env.EDMS_LOOPBACK_TOKEN?.trim();
  if (!expected) return true;
  const supplied = request.headers.get("x-edms-loopback-token") ?? "";
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function unauthorizedApi(message: string): NextResponse {
  return NextResponse.json({ ok: false, error: message }, { status: 401 });
}

export function proxy(request: NextRequest) {
  // Electron injects this per-boot secret into requests originating only from
  // the EDMS webContents. It protects APIs as well as pages and is checked
  // before any authentication or health handler runs.
  if (!hasValidLoopbackToken(request)) return unauthorizedApi("Unauthorized loopback request");

  const pathname = request.nextUrl.pathname;
  const isApi = pathname.startsWith("/api/");
  const isLogin = pathname === "/login" || pathname.startsWith("/login/");
  const raw = request.cookies.get(SESSION_COOKIE)?.value;
  const verified = raw ? verifySession(raw) : null;

  // Health is the Electron boot probe: the loopback credential protects it in
  // desktop mode, but a user session is not required. Every other API and page
  // receives the same preliminary signed-cookie gate.
  if (!verified && !isLogin && pathname !== "/api/health") {
    if (isApi) return unauthorizedApi("Authentication required");
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    const response = NextResponse.redirect(url);
    if (raw) response.cookies.set(SESSION_COOKIE, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
    return response;
  }

  // Always overwrite the internal marker so a client cannot spoof the login
  // context to make an invalid database session render a protected page.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(LOGIN_CONTEXT_HEADER, isLogin ? "1" : "0");
  requestHeaders.set(API_CONTEXT_HEADER, isApi ? "1" : "0");
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  if (raw && !verified) {
    response.cookies.set(SESSION_COOKIE, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
  }
  return response;
}

export const config = {
  matcher: "/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg|.*\\.svg|.*\\.png|.*\\.ico).*)",
};
