"use server";

import crypto from "node:crypto";
import { redirect } from "next/navigation";
import { get, run } from "@/lib/db";
import { getAppUrl } from "@/lib/app-url";
import { hashPassword } from "@/lib/password";
import { mailConfigured, sendMail } from "@/lib/mail";
import type { User } from "@/lib/types";

function tokenHash(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function requestPasswordResetAction(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!email) redirect("/forgot-password?error=Enter+your+account+email.");
  if (!mailConfigured()) {
    redirect(
      "/forgot-password?error=Email+delivery+is+not+configured.+Ask+the+owner+to+set+up+SMTP+or+use+the+CLI+password+reset."
    );
  }
  const user = get<User>("SELECT * FROM users WHERE lower(email) = ?", [email]);
  if (user) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + 30 * 60 * 1000);
    run("DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?", [
      user.id,
      new Date().toISOString(),
    ]);
    run(
      "INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
      [crypto.randomUUID(), user.id, tokenHash(token), expires.toISOString(), new Date().toISOString()]
    );
    const link = `${getAppUrl()}/reset-password?token=${encodeURIComponent(token)}`;
    try {
      await sendMail({
        to: user.email,
        subject: "Reset your Studio Hub password",
        text: `Use this one-time link to reset your Studio Hub password:\n\n${link}\n\nIt expires in 30 minutes. If you did not request this, ignore this email.`,
        html: `<p>Use this one-time link to reset your Studio Hub password:</p><p><a href="${link}">${link}</a></p><p>It expires in 30 minutes. If you did not request this, ignore this email.</p>`,
      });
    } catch (error) {
      console.error("Password reset email failed:", (error as Error).message);
      redirect("/forgot-password?error=Could+not+send+the+reset+email.+Try+again+or+use+the+CLI+reset.");
    }
  }
  // Always show the same result; never reveal whether an account exists.
  redirect("/forgot-password?sent=1");
}

export async function resetPasswordAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("newPassword") ?? "");
  const confirm = String(formData.get("confirmPassword") ?? "");
  if (!token || password.length < 10) {
    redirect("/reset-password?error=The+password+must+be+at+least+10+characters.");
  }
  if (password !== confirm) {
    redirect(`/reset-password?token=${encodeURIComponent(token)}&error=The+passwords+do+not+match.`);
  }
  const record = get<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM password_resets
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`,
    [tokenHash(token), new Date().toISOString()]
  );
  if (!record) {
    redirect("/reset-password?error=This+reset+link+is+expired+or+already+used.");
  }
  const now = new Date().toISOString();
  run("UPDATE users SET password_hash = ? WHERE id = ?", [hashPassword(password), record.user_id]);
  run("UPDATE password_resets SET used_at = ? WHERE id = ?", [now, record.id]);
  run("DELETE FROM password_resets WHERE user_id = ?", [record.user_id]);
  run("DELETE FROM sessions WHERE user_id = ?", [record.user_id]);
  redirect("/login?reset=1");
}
