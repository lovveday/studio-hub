import nodemailer from "nodemailer";
import { integrationConfig, integrationSecret } from "./providers/credentials";

export type MailConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
};

export function mailConfig(): MailConfig | null {
  const config = integrationConfig("smtp");
  const host = String(config.host ?? process.env.SMTP_HOST ?? "").trim();
  const user = String(config.user ?? process.env.SMTP_USER ?? "").trim();
  const pass =
    integrationSecret("smtp", "email") || process.env.SMTP_PASS || "";
  const port = Number(config.port ?? process.env.SMTP_PORT ?? 587);
  const from = String(config.from ?? process.env.MAIL_FROM ?? user).trim();
  if (!host || !user || !pass || !from) return null;
  return {
    host,
    port: Number.isFinite(port) && port > 0 ? port : 587,
    secure: port === 465,
    user,
    pass,
    from,
  };
}

export function mailConfigured(): boolean {
  return Boolean(mailConfig() || process.env.RESEND_API_KEY);
}

export async function sendMail(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<void> {
  const config = mailConfig();
  if (config) {
    const transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: { user: config.user, pass: config.pass },
    });
    await transporter.sendMail({
      from: config.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
    return;
  }
  const resendKey = process.env.RESEND_API_KEY || "";
  if (!resendKey) {
    throw new Error("Email delivery is not configured. Add SMTP or RESEND_API_KEY.");
  }
  const from = process.env.MAIL_FROM || "Studio Hub <onboarding@resend.dev>";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      text: input.text,
      html: input.html,
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Email delivery failed (${response.status}): ${body.slice(0, 200)}`);
  }
}
