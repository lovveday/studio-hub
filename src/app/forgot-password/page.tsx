import Link from "next/link";
import { ArrowLeft, Mail } from "lucide-react";
import { requestPasswordResetAction } from "@/app/actions/password-reset";
import { Button, Card, Input, Notice } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; error?: string }>;
}) {
  const params = await searchParams;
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
              <Mail className="h-4 w-4" />
            </span>
            <div>
              <h1 className="display text-2xl">Reset your password</h1>
              <p className="text-xs text-muted">We will email a one-time link that expires in 30 minutes.</p>
            </div>
          </div>
          {params.sent ? (
            <Notice tone="success">
              If that email belongs to a Studio Hub account, a reset link is on its way.
            </Notice>
          ) : null}
          {params.error ? <Notice tone="error">{params.error}</Notice> : null}
          <form action={requestPasswordResetAction} className="space-y-4">
            <label htmlFor="reset-email" className="block text-xs font-semibold text-ink/80">
              Account email
            </label>
            <Input id="reset-email" name="email" type="email" autoComplete="email" required placeholder="you@example.com" />
            <Button type="submit" variant="coral" className="w-full">
              Send reset link
            </Button>
          </form>
          <p className="text-[10px] leading-relaxed text-muted">
            Email reset only works if the owner has configured SMTP. If it is not configured, use the
            local password reset script on the machine running Studio Hub.
          </p>
        </div>
      </Card>
    </main>
  );
}
