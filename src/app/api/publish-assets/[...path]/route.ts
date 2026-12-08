import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { appSecret } from "@/lib/crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
};

function fail(message: string, status = 403): Response {
  return new Response(message, { status });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path: parts } = await params;
  const relative = parts.join("/");
  const url = new URL(request.url);
  const expires = Number(url.searchParams.get("expires") || 0);
  const signature = url.searchParams.get("signature") || "";
  if (!relative || relative.includes("..") || !Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000)) {
    return fail("This media link has expired.", 403);
  }

  const expected = crypto
    .createHmac("sha256", appSecret())
    .update(`${relative}:${expires}`)
    .digest("base64url");
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return fail("Invalid media link.", 403);
  }

  const storageRoot = path.resolve(process.cwd(), "storage");
  const fullPath = path.resolve(storageRoot, relative);
  if (!fullPath.startsWith(`${storageRoot}${path.sep}`)) return fail("Invalid media path.", 403);

  try {
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) return fail("Not found.", 404);
    const stream = Readable.toWeb(fs.createReadStream(fullPath)) as ReadableStream;
    return new Response(stream, {
      headers: {
        "Content-Type": MIME[path.extname(fullPath).toLowerCase()] || "application/octet-stream",
        "Content-Length": String(stat.size),
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return fail("Not found.", 404);
  }
}
