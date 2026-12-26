"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createSession, requireUser } from "@/lib/auth";
import { get, run } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/password";

export async function updateProfileAction(formData: FormData) {
  const user = await requireUser();
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (name.length < 2) {
    redirect("/settings?error=Enter the name you want shown in the app.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    redirect("/settings?error=Enter+a+valid+account+email.");
  }
  const duplicate = get<{ id: string }>(
    "SELECT id FROM users WHERE lower(email) = ? AND id <> ?",
    [email, user.id]
  );
  if (duplicate) {
    redirect("/settings?error=That+email+is+already+used+by+another+user.");
  }
  run("UPDATE users SET name = ?, email = ? WHERE id = ?", [name, email, user.id]);
  revalidatePath("/", "layout");
  revalidatePath("/settings");
  revalidatePath("/dashboard");
  redirect("/settings?profile=1");
}

export async function changePasswordAction(formData: FormData) {
  const user = await requireUser();
  const current = String(formData.get("currentPassword") ?? "");
  const next = String(formData.get("newPassword") ?? "");
  const confirm = String(formData.get("confirmPassword") ?? "");
  if (!verifyPassword(current, user.password_hash)) {
    redirect("/settings?error=Current+password+is+incorrect.");
  }
  if (next.length < 10) {
    redirect("/settings?error=New+password+must+be+at+least+10+characters.");
  }
  if (next !== confirm) {
    redirect("/settings?error=New+passwords+do+not+match.");
  }
  run("UPDATE users SET password_hash = ? WHERE id = ?", [hashPassword(next), user.id]);
  // Changing the password invalidates every existing 30-day session, including
  // sessions held by anyone else. A fresh session is issued for this browser.
  run("DELETE FROM sessions WHERE user_id = ?", [user.id]);
  await createSession(user.id);
  revalidatePath("/", "layout");
  redirect("/settings?password=changed");
}

export async function signOutOtherSessionsAction() {
  const user = await requireUser();
  run("DELETE FROM sessions WHERE user_id = ?", [user.id]);
  await createSession(user.id);
  revalidatePath("/", "layout");
  redirect("/settings?password=sessions");
}
