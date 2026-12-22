import crypto from "node:crypto";
import { all, get, run } from "./db";
import type { ProviderProfileView } from "./providers/uploadpost";
import {
  fetchPostAnalytics,
  fetchPostComments,
  fetchProfileAnalytics,
  fetchRemoteProfile,
  listProviderProfiles,
} from "./providers/uploadpost";
import { setSetting } from "./data";

type MetricRow = {
  id: string;
  brand_id: string;
  platform: string;
  date: string;
  followers: number;
  reach: number;
  impressions: number;
  engagements: number;
  clicks: number;
};

type MetricInput = {
  brandId: string;
  platform: string;
  date: string;
  followers?: number;
  reach?: number;
  impressions?: number;
  engagements?: number;
  clicks?: number;
};

const SUPPORTED_PLATFORMS = new Set([
  "instagram",
  "facebook",
  "x",
  "tiktok",
  "linkedin",
  "youtube",
  "threads",
  "pinterest",
  "bluesky",
]);

function dateKey(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function numberOrUndefined(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
}

function upsertMetric(input: MetricInput) {
  const existing = get<MetricRow>(
    "SELECT * FROM metrics_daily WHERE brand_id = ? AND platform = ? AND date = ?",
    [input.brandId, input.platform, input.date]
  );
  if (existing) {
    run(
      `UPDATE metrics_daily SET
         followers = COALESCE(?, followers),
         reach = COALESCE(?, reach),
         impressions = COALESCE(?, impressions),
         engagements = COALESCE(?, engagements),
         clicks = COALESCE(?, clicks)
       WHERE id = ?`,
      [
        input.followers ?? null,
        input.reach ?? null,
        input.impressions ?? null,
        input.engagements ?? null,
        input.clicks ?? null,
        existing.id,
      ]
    );
    return;
  }
  run(
    `INSERT INTO metrics_daily
     (id, brand_id, platform, date, followers, reach, impressions, engagements, clicks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      input.brandId,
      input.platform,
      input.date,
      input.followers ?? 0,
      input.reach ?? 0,
      input.impressions ?? 0,
      input.engagements ?? 0,
      input.clicks ?? 0,
    ]
  );
}

function providerOf(requestJson: string): string {
  try {
    return String((JSON.parse(requestJson || "{}") as { provider?: string }).provider ?? "");
  } catch {
    return "";
  }
}

async function syncCommentsForPost(
  brandId: string,
  postId: string,
  platform: string,
  profileUsername: string,
  platformPostId: string
) {
  if (!["instagram", "facebook", "tiktok"].includes(platform)) return;
  if (!platformPostId || platformPostId.startsWith("mock-")) return;
  const comments = await fetchPostComments(profileUsername, platform, platformPostId);
  for (const raw of comments) {
    const comment = raw as Record<string, unknown>;
    const externalId = String(comment.id ?? comment.comment_id ?? "").trim();
    const text = String(comment.text ?? comment.message ?? "").trim();
    if (!externalId || !text) continue;
    const user = (comment.user ?? {}) as Record<string, unknown>;
    const from = (comment.from ?? {}) as Record<string, unknown>;
    const author = String(
      user.username ?? user.name ?? from.name ?? comment.username ?? comment.author ?? "Unknown"
    );
    const handle = String(
      user.username ?? from.username ?? comment.username ?? comment.author_handle ?? ""
    );
    const createdAt = String(
      comment.timestamp ?? comment.created_time ?? new Date().toISOString()
    );
    const sentiment = /[?？]/.test(text) ? "question" : "neutral";
    run(
      `INSERT OR IGNORE INTO comments
       (id, brand_id, post_id, platform, author, author_handle, text, sentiment, status, reply_draft, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', '', ?)`,
      [
        `sync-${platform}-${externalId}`,
        brandId,
        postId,
        platform,
        author,
        handle.startsWith("@") ? handle : handle ? `@${handle}` : "",
        text,
        sentiment,
        new Date(createdAt).toISOString(),
      ]
    );
  }
}

async function syncBrand(profile: ProviderProfileView): Promise<{
  brandId: string;
  platforms: string[];
  errors: string[];
}> {
  const errors: string[] = [];
  const platforms = profile.connectedPlatforms.filter((platform) => SUPPORTED_PLATFORMS.has(platform));
  if (!platforms.length) return { brandId: profile.brand_id, platforms: [], errors: ["No connected platforms."] };

  let facebookPageId: string | undefined;
  try {
    facebookPageId = (await fetchRemoteProfile(profile.profile_username)).facebookPageId;
  } catch (error) {
    errors.push(`Profile details: ${(error as Error).message}`);
  }

  const analytics = await fetchProfileAnalytics(profile.profile_username, platforms, facebookPageId);
  for (const platform of platforms) {
    const data = analytics[platform];
    if (!data || data.success === false || data.quota_exceeded === true) {
      const reason = String(data?.message ?? data?.notice ?? "not available");
      errors.push(`${platform}: ${reason}`);
      continue;
    }

    const reachSeries = Array.isArray(data.reach_timeseries)
      ? (data.reach_timeseries as Array<{ date?: string; value?: unknown }>)
      : [];
    const impressionSeries = Array.isArray(data.impressions_timeseries)
      ? (data.impressions_timeseries as Array<{ date?: string; value?: unknown }>)
      : [];
    const series = reachSeries.length ? reachSeries : impressionSeries;
    const followers = numberOrUndefined(data.followers);
    const earliest = dateKey(-30);

    for (const point of series) {
      const date = String(point.date ?? "");
      if (!date || date < earliest) continue;
      const value = numberOrUndefined(point.value) ?? 0;
      upsertMetric({
        brandId: profile.brand_id,
        platform,
        date,
        reach: value,
        impressions: impressionSeries.find((item) => item.date === date)?.value != null
          ? numberOrUndefined(impressionSeries.find((item) => item.date === date)?.value)
          : undefined,
        followers: date === dateKey(0) ? followers : undefined,
      });
    }
    if (!series.length && followers !== undefined) {
      upsertMetric({ brandId: profile.brand_id, platform, date: dateKey(0), followers });
    }
  }

  // Engagement and click metrics are per-post; aggregate them by the day the
  // post was published. Profile-level totals are rolling 30-day totals and
  // must not be added to a 7-day dashboard.
  const attempts = all<{
    post_id: string;
    platform: string;
    external_id: string;
    request_json: string;
    created_at: string;
  }>(
    `SELECT pa.post_id, pa.platform, pa.external_id, pa.request_json, pa.created_at
     FROM publish_attempts pa
     JOIN posts p ON p.id = pa.post_id
     WHERE p.brand_id = ? AND pa.status = 'published'
       AND pa.external_id IS NOT NULL AND pa.external_id NOT LIKE 'mock-%'
       AND pa.created_at >= ?
     ORDER BY pa.created_at DESC
     LIMIT 40`,
    [profile.brand_id, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()]
  );
  const seen = new Set<string>();
  const perDay = new Map<string, { engagements: number; clicks: number }>();
  for (const attempt of attempts) {
    if (!platforms.includes(attempt.platform)) continue;
    const provider = providerOf(attempt.request_json);
    if (provider !== "uploadpost" && provider !== "socialapi") continue;
    const key = `${attempt.platform}:${attempt.external_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const payload = await fetchPostAnalytics(
        profile.profile_username,
        attempt.platform,
        attempt.external_id
      );
      const platformBlock =
        ((payload.platforms as Record<string, unknown> | undefined)?.[attempt.platform] ??
          {}) as Record<string, unknown>;
      const metrics = (platformBlock.post_metrics ??
        (payload.post_metrics as Record<string, unknown> | undefined) ??
        {}) as Record<string, unknown>;
      const engagements =
        (numberOrUndefined(metrics.likes) ?? 0) +
        (numberOrUndefined(metrics.comments) ?? 0) +
        (numberOrUndefined(metrics.shares) ?? 0) +
        (numberOrUndefined(metrics.saves) ?? 0) +
        (numberOrUndefined(metrics.favorites) ?? 0) +
        (numberOrUndefined(metrics.reposts) ?? 0);
      const clicks =
        (numberOrUndefined(metrics.clicks) ?? 0) +
        (numberOrUndefined(metrics.link_clicks) ?? 0) +
        (numberOrUndefined(metrics.outbound_clicks) ?? 0);
      if (!engagements && !clicks) continue;
      const date = attempt.created_at.slice(0, 10);
      const keyDate = `${attempt.platform}:${date}`;
      const current = perDay.get(keyDate) ?? { engagements: 0, clicks: 0 };
      current.engagements += engagements;
      current.clicks += clicks;
      perDay.set(keyDate, current);
      await syncCommentsForPost(
        profile.brand_id,
        attempt.post_id,
        attempt.platform,
        profile.profile_username,
        attempt.external_id
      );
    } catch (error) {
      errors.push(`${attempt.platform} post analytics: ${(error as Error).message}`);
    }
  }
  for (const [key, values] of perDay) {
    const [platform, date] = key.split(":");
    upsertMetric({
      brandId: profile.brand_id,
      platform,
      date,
      engagements: values.engagements,
      clicks: values.clicks,
    });
  }

  return { brandId: profile.brand_id, platforms, errors };
}

export async function syncAnalytics() {
  const profiles = listProviderProfiles().filter(
    (profile) => profile.provider === "uploadpost" && profile.status === "connected"
  );
  const results = [];
  for (const profile of profiles) {
    try {
      results.push(await syncBrand(profile));
    } catch (error) {
      results.push({
        brandId: profile.brand_id,
        platforms: [],
        errors: [(error as Error).message],
      });
    }
  }
  setSetting("analytics.last_sync", new Date().toISOString());
  return results;
}
