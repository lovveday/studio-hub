import Link from "next/link";
import { ArrowLeft, KeyRound } from "lucide-react";
import { resetPasswordAction } from "@/app/actions/password-reset";
import { Button, Card, Input, Notice } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const params = await searchParams;
  const token = params.token ?? "";
  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper p-6">
      <Card className="w-full max-w-md">
        <div className="space-y-5 p-6">
          <Link href="/login" className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted hover:text-ink">
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to login
          </Link>
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-coral-soft text-coral">
              <KeyRound className="h-4 w-4" />
            </span>
            <div>
              <h1 className="display text-2xl">Choose a new password</h1>
              <p className="text-xs text-muted">This one-time link expires 30 minutes after it was sent.</p>
            </div>
          </div>
          {params.error ? <Notice tone="error">{params.error}</Notice> : null}
          {token ? (
            <form action={resetPasswordAction} className="space-y-4">
              <input type="hidden" name="token" value={token} />
              <div>
                <label htmlFor="new-password" className="mb-1 block text-xs font-semibold text-ink/80">
                  New password
                </label>
                <Input id="new-password" name="newPassword" type="password" autoComplete="new-password" minLength={10} required />
              </div>
              <div>
                <label htmlFor="confirm-password" className="mb-1 block text-xs font-semibold text-ink/80">
                  Confirm password
                </label>
                <Input id="confirm-password" name="confirmPassword" type="password" autoComplete="new-password" minLength={10} required />
              </div>
              <Button type="submit" variant="coral" className="w-full">
                Reset password
              </Button>
            </form>
          ) : (
            <Notice tone="error">This reset link is missing a token. Request a new one.</Notice>
          )}
        </div>
      </Card>
    </main>
  );
}
