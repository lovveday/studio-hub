import "./load-env";
import crypto from "node:crypto";
import { all, get, run } from "../src/lib/db";
import { publishPost } from "../src/lib/publishers";
import {
  dueStoryPlans,
  markStoryReady,
  parseStickers,
  stickerSummary,
  storyPlatformMeta,
} from "../src/lib/stories";
import type { Post, StoryPlatform } from "../src/lib/types";

const TICK_MS = 60_000;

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
  for (const post of overdue) {
    for (const user of users) {
      notify({
        userId: user.id,
        brandId: post.brand_id,
        type: "overdue",
        title: `Overdue: ${post.title}`,
        body: "The scheduled time has passed and the post is not published.",
        link: `/posts/${post.id}`,
        dedupeKey: `overdue:${post.id}:${today}:${user.id}`,
      });
    }
    overdueCount += 1;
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
