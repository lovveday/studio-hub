import "./load-env";
import crypto from "node:crypto";
import { all, get, run } from "../src/lib/db";
import { publishPost } from "../src/lib/publishers";
import { getPost, getPostVariants, listPublishAttempts } from "../src/lib/data";
import { reconcileUploadPostRequest } from "../src/lib/providers/uploadpost";
import { syncAnalytics } from "../src/lib/analytics";
import {
  dueStoryPlans,
  markStoryReady,
  parseStickers,
  stickerSummary,
  storyPlatformMeta,
} from "../src/lib/stories";
import type { Post, StoryPlatform } from "../src/lib/types";

const TICK_MS = 60_000;
let lastAnalyticsSync = 0;

type UserRow = { id: string; name: string };

function notify(input: {
  userId: string;
  brandId: string;
  type: string;
  title: string;
  body: string;
  link: string;
  dedupeKey: string;
}) {
  run(
    `INSERT OR IGNORE INTO notifications
     (id, user_id, brand_id, type, title, body, link, dedupe_key, read_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      crypto.randomUUID(),
      input.userId,
      input.brandId,
      input.type,
      input.title,
      input.body,
      input.link,
      input.dedupeKey,
      new Date().toISOString(),
    ]
  );
}

function log(action: string, detail: string) {
  run(
    `INSERT INTO activity_log (id, brand_id, user_id, action, entity, entity_id, detail, created_at)
     VALUES (?, NULL, NULL, ?, 'system', NULL, ?, ?)`,
    [crypto.randomUUID(), action, detail, new Date().toISOString()]
  );
}

async function reconcilePendingUploads() {
  const rows = all<{ id: string; post_id: string; platform: string; request_json: string }>(
    `SELECT id, post_id, platform, request_json
     FROM publish_attempts
     WHERE status = 'retrying' AND created_at > ?`,
    [new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()]
  );
  const groups = new Map<string, { postId: string; requestId: string; rows: typeof rows }>();
  for (const row of rows) {
    let requestId = "";
    try {
      requestId = String((JSON.parse(row.request_json || "{}") as { requestId?: string }).requestId || "");
    } catch {
      requestId = "";
    }
    if (!requestId) continue;
    const key = `${row.post_id}:${requestId}`;
    const group = groups.get(key) ?? { postId: row.post_id, requestId, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    const results = await reconcileUploadPostRequest(group.requestId);
    if (!results) continue;
    for (const row of group.rows) {
      const result = results.get(row.platform);
      if (!result) continue;
      run(
        `UPDATE publish_attempts
         SET status = ?, external_id = ?, external_url = ?, error = ?, response_json = ?
         WHERE id = ?`,
        [
          result.status,
          result.externalId ?? null,
          result.externalUrl ?? null,
          result.error ?? null,
          JSON.stringify({ status: result.status, externalId: result.externalId ?? null }),
          row.id,
        ]
      );
    }
    const post = getPost(group.postId);
    if (!post || post.status === "published") continue;
    const variants = getPostVariants(group.postId);
    const latest = new Map<string, string>();
    for (const attempt of listPublishAttempts(group.postId)) {
      if (!latest.has(attempt.platform)) latest.set(attempt.platform, attempt.status);
    }
    const published = variants.filter((variant) => latest.get(variant.platform) === "published").length;
    const failed = variants.filter((variant) => latest.get(variant.platform) === "failed").length;
    const status = published === variants.length ? "published" : published > 0 || failed < variants.length ? "ready" : "failed";
    run("UPDATE posts SET status = ?, updated_at = ? WHERE id = ?", [status, new Date().toISOString(), group.postId]);
    log("Reconciled publish", `${post.title}: ${published}/${variants.length} confirmed · ${failed} failed`);
    for (const user of all<UserRow>("SELECT id, name FROM users")) {
      notify({
        userId: user.id,
        brandId: post.brand_id,
        type: "publish",
        title: status === "published" ? "Post published" : "Publish partially confirmed",
        body: `${published} of ${variants.length} targets confirmed${failed ? ` · ${failed} failed` : ""}.`,
        link: `/posts/${post.id}`,
        dedupeKey: `reconcile:${post.id}:${published}:${failed}`,
      });
    }
  }
}

async function tick() {
  const users = all<UserRow>("SELECT id, name FROM users");
  const now = new Date();
  const nowIso = now.toISOString();
  const in48 = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
  const today = nowIso.slice(0, 10);
  let dueCount = 0;
  let prepCount = 0;
  let overdueCount = 0;
  let storyCount = 0;

  // Reclaim posts whose publish process died mid-flight. A normal publish is
  // capped well below this; this prevents a crash from stranding a post.
  run(
    "UPDATE posts SET status = 'scheduled', updated_at = ? WHERE status = 'publishing' AND updated_at < ?",
    [nowIso, new Date(Date.now() - 15 * 60 * 1000).toISOString()]
  );

  await reconcilePendingUploads();

  if (Date.now() - lastAnalyticsSync > 30 * 60 * 1000) {
    lastAnalyticsSync = Date.now();
    try {
      await syncAnalytics();
    } catch (error) {
      log("Analytics sync failed", (error as Error).message);
    }
  }

  const due = all<Post>(
    `SELECT * FROM posts WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?`,
    [nowIso]
  );
  for (const post of due) {
    let summary = { published: 0, assisted: 0, failed: 0, total: 0 };
    try {
      summary = await publishPost(post.id, null);
    } catch (error) {
      log("Publish failed", `${post.title}: ${(error as Error).message}`);
      run("UPDATE posts SET status = 'ready', updated_at = ? WHERE id = ?", [nowIso, post.id]);
    }
    const published = summary.published > 0;
    for (const user of users) {
      notify({
        userId: user.id,
        brandId: post.brand_id,
        type: "publish",
        title: published ? `Published: ${post.title}` : `Ready to post: ${post.title}`,
        body: published
          ? `${summary.published} channel${summary.published === 1 ? "" : "s"} published. ${summary.assisted} assisted target${summary.assisted === 1 ? "" : "s"} remain.`
          : "The scheduled time has arrived. Open the post kit, copy the copy, and mark it posted.",
        link: `/posts/${post.id}`,
        dedupeKey: `due:${post.id}:${user.id}`,
      });
    }
    log(
      "Post due",
      `${post.title} · ${summary.published} published · ${summary.assisted} assisted · ${summary.failed} failed`
    );
    dueCount += 1;
  }

  const stories = dueStoryPlans(now);
  for (const plan of stories) {
    markStoryReady(plan.id);
    const platform = storyPlatformMeta(plan.platform as StoryPlatform);
    const sticker = parseStickers(plan.sticker_json)[0];
    for (const user of users) {
      notify({
        userId: user.id,
        brandId: plan.brand_id,
        type: "story",
        title: `Story due: ${plan.title}`,
        body: sticker
          ? `Open ${platform.label}, post the creative, add the ${sticker.type} sticker (${stickerSummary(sticker)}), then mark it posted.`
          : `Open ${platform.label}, post the creative as a plain story, then mark it posted.`,
        link: `/stories/${plan.id}`,
        dedupeKey: `story:${plan.id}:${user.id}`,
      });
    }
    log("Story due", `${plan.title} · ${platform.label} · ${sticker ? sticker.type : "plain"}`);
    storyCount += 1;
  }

  const prep = all<Post>(
    `SELECT * FROM posts
     WHERE status IN ('draft','needs_review') AND scheduled_at IS NOT NULL
       AND scheduled_at > ? AND scheduled_at <= ?`,
    [nowIso, in48]
  );
  for (const post of prep) {
    for (const user of users) {
      notify({
        userId: user.id,
        brandId: post.brand_id,
        type: "prep",
        title: `Prep now: ${post.title}`,
        body: "This post is inside the 48-hour prep window and still needs copy or approval.",
        link: `/posts/${post.id}`,
        dedupeKey: `prep:${post.id}:${today}:${user.id}`,
      });
    }
    prepCount += 1;
  }

  const overdue = all<Post>(
    `SELECT * FROM posts
     WHERE status IN ('draft','needs_review','approved') AND scheduled_at IS NOT NULL AND scheduled_at < ?`,
    [nowIso]
  );
  const overdueByBrand = new Map<string, Post[]>();
  for (const post of overdue) {
    const list = overdueByBrand.get(post.brand_id) ?? [];
    list.push(post);
    overdueByBrand.set(post.brand_id, list);
  }
  for (const [brandId, posts] of overdueByBrand) {
    for (const user of users) {
      notify({
        userId: user.id,
        brandId,
        type: "overdue",
        title: `${posts.length} overdue post${posts.length === 1 ? "" : "s"}`,
        body: "The scheduled time has passed and these posts are not published. Open the calendar to review them.",
        link: "/calendar",
        dedupeKey: `overdue-digest:${brandId}:${today}:${user.id}`,
      });
    }
    overdueCount += posts.length;
  }

  const counts = {
    posts: Number(get<{ c: number }>("SELECT count(*) AS c FROM posts")?.c ?? 0),
    notifications: Number(get<{ c: number }>("SELECT count(*) AS c FROM notifications")?.c ?? 0),
  };
  console.log(
    `[worker ${new Date().toLocaleTimeString("en-GB")}] due=${dueCount} stories=${storyCount} prep=${prepCount} overdue=${overdueCount} posts=${counts.posts} notifications=${counts.notifications}`
  );
}

console.log("Studio Hub worker started. Checking every 60 seconds. Press Ctrl+C to stop.");
void tick();
setInterval(() => void tick(), TICK_MS);
