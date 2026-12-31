import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getAppUrl } from "./app-url";
import { appSecret } from "./crypto";

const ASSET_DIR = path.join(process.cwd(), "storage", "assets");
export const ASSET_MAX_BYTES = 50 * 1024 * 1024;

export type AssetKind = "image" | "video" | "audio" | "file";

export function kindForMime(mime: string): AssetKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

export function assetUrl(relativePath: string, provider: "local" | "r2" = "local"): string {
  const normalized = relativePath.replace(/\\/g, "/");
  if (provider === "r2") {
    const base = (process.env.R2_PUBLIC_BASE_URL || "").replace(/\/$/, "");
    return base ? `${base}/${normalized}` : "#r2-public-url-missing";
  }
  const relative = normalized.replace(/^storage\//, "");
  return `/api/files/${relative}`;
}

function isPubliclyFetchable(base: string): boolean {
  try {
    const host = new URL(base).hostname.toLowerCase();
    if (host.endsWith(".local") || host.endsWith(".ts.net")) return false;
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * A short-lived public URL that Upload-Post / SocialAPI can fetch.
 * The normal /api/files route requires a session; remote publishers cannot use it.
 * Tailnet-only (.ts.net) URLs are not reachable by these providers, so they fall
 * back to a direct file upload (or use R2, whose public URL is fetchable).
 */
export function signedAssetUrl(
  relativePath: string,
  provider: "local" | "r2" = "local",
  ttlSeconds = 6 * 60 * 60
): string | null {
  const normalized = relativePath.replace(/\\/g, "/");
  if (provider === "r2") {
    const base = (process.env.R2_PUBLIC_BASE_URL || "").replace(/\/$/, "");
    return base ? `${base}/${normalized}` : null;
  }
  const base = getAppUrl().replace(/\/$/, "");
  if (!base || !isPubliclyFetchable(base)) return null;
  const relative = normalized.replace(/^storage\//, "");
  const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
  const signature = crypto
    .createHmac("sha256", appSecret())
    .update(`${relative}:${expires}`)
    .digest("base64url");
  return `${base}/api/publish-assets/${relative}?expires=${expires}&signature=${signature}`;
}

export function saveAssetBuffer(buffer: Buffer, originalName: string, mimeType: string) {
  if (buffer.byteLength > ASSET_MAX_BYTES) {
    throw new Error("Assets must be under 50 MB.");
  }
  fs.mkdirSync(ASSET_DIR, { recursive: true });
  const safeName =
    originalName.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 90) || "asset";
  const storedName = `${crypto.randomUUID()}-${safeName}`;
  const fullPath = path.join(ASSET_DIR, storedName);
  fs.writeFileSync(fullPath, buffer);
  return {
    relativePath: path.join("storage", "assets", storedName),
    size: buffer.byteLength,
    checksum: crypto.createHash("sha256").update(buffer).digest("hex"),
    kind: kindForMime(mimeType),
    mimeType: mimeType || "application/octet-stream",
  };
}

export function removeAssetFile(relativePath: string) {
  const root = path.join(process.cwd(), "storage", "assets");
  const fullPath = path.join(root, path.basename(relativePath));
  if (!fullPath.startsWith(root + path.sep)) return;
  try {
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch {
    // File cleanup is best-effort; the database row is removed separately.
  }
}
