import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import { db, dbReady } from "@/db";
import { sql } from "drizzle-orm";
import { checkpointWal } from "@/lib/db-maintenance";
import { createPreUpgradeSnapshot, resolveDataPaths } from "@/lib/upgrade-engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    await dbReady;
    await db.run(sql`SELECT 1`);
    return Response.json({ ok: true, service: "edms-archive" });
  } catch {
    return Response.json({ ok: false, service: "edms-archive" }, { status: 500 });
  }
}

function suppliedLoopbackToken(request: Request): string {
  const header = request.headers.get("x-edms-loopback-token");
  if (header) return header;
  const authorization = request.headers.get("authorization") ?? "";
  return authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
}

function tokensEqual(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

async function maintenanceAction(request: Request): Promise<string | null> {
  const url = new URL(request.url);
  if (url.searchParams.get("checkpoint") === "1") return "checkpoint";
  if (url.searchParams.get("snapshot") === "1") return "snapshot";
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return null;
  try {
    const body = await request.json() as { action?: unknown };
    return typeof body.action === "string" ? body.action : null;
  } catch {
    return null;
  }
}

/** Electron-only loopback maintenance; proxy and this route both require the token. */
export async function POST(request: Request) {
  const loopbackToken = process.env.EDMS_LOOPBACK_TOKEN;
  if (!loopbackToken) {
    return Response.json({ ok: false, error: "Desktop maintenance is disabled" }, { status: 403 });
  }
  if (!tokensEqual(suppliedLoopbackToken(request), loopbackToken)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const action = await maintenanceAction(request);
  try {
    if (action === "checkpoint") {
      const checkpoint = await checkpointWal("TRUNCATE");
      if (!checkpoint) {
        return Response.json({ ok: false, error: "WAL checkpoint failed" }, { status: 500 });
      }
      if (checkpoint.busy) {
        return Response.json(
          { ok: false, error: "WAL checkpoint is busy", checkpoint },
          { status: 409 },
        );
      }
      return Response.json({ ok: true, action: "checkpoint", checkpoint });
    }

    if (action === "snapshot") {
      const snapshotPath = await createPreUpgradeSnapshot("desktop-maintenance");
      if (!snapshotPath) {
        return Response.json({ ok: false, error: "No database snapshot was created" }, { status: 500 });
      }
      const { dataDir, backupsDir } = resolveDataPaths();
      const name = path.basename(snapshotPath);
      const relative = path.relative(dataDir, snapshotPath);
      if (
        path.dirname(snapshotPath) !== backupsDir ||
        relative.startsWith("..") ||
        path.isAbsolute(relative)
      ) {
        throw new Error("Snapshot path is outside the configured backup directory");
      }
      // Only a sanitized relative path and basename cross the maintenance API.
      return Response.json({
        ok: true,
        action: "snapshot",
        name,
        path: relative.split(path.sep).join("/"),
      });
    }

    return Response.json({ ok: false, error: "Unsupported maintenance action" }, { status: 400 });
  } catch {
    return Response.json({ ok: false, error: "Maintenance action failed" }, { status: 500 });
  }
}
