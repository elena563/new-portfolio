import type { Handler } from '@netlify/functions';
import { z } from 'zod';

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = rateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 5) return false;
  entry.count++;
  return true;
}

const ContactSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email().max(200),
  message: z.string().min(10).max(2000),
  'cf-turnstile-response': z.string().min(1),
});

export const handler: Handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  if (event.headers['content-type'] !== 'application/json') {
    return { statusCode: 415, body: 'Unsupported Media Type' };
  }

  const ip = event.headers['x-forwarded-for'] ?? 'unknown';
  if (!checkRateLimit(ip)) {
    return { statusCode: 429, body: JSON.stringify({ error: 'RATE_LIMITED' }) };
  }

  let body: unknown;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: 'INVALID_DATA' }) };
  }

  const parsed = ContactSchema.safeParse(body);
  if (!parsed.success) {
    return { statusCode: 400, body: JSON.stringify({ error: 'INVALID_DATA' }) };
  }

  const { name, email, message, 'cf-turnstile-response': turnstileToken } = parsed.data;

  const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      secret: process.env.TURNSTILE_SECRET_KEY,
      response: turnstileToken,
    }),
  });
  const { success } = await verifyRes.json();
  if (!success) {
    return { statusCode: 400, body: JSON.stringify({ error: 'CAPTCHA_FAILED' }) };
  }

  const emailRes = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: 'onboarding@resend.dev',
      to: 'info.elenazen@gmail.com',
      reply_to: email,
      subject: `Nuovo messaggio da ${name}`,
      text: `Nome: ${name}\nEmail: ${email}\n\nMessaggio:\n${message}`,
    }),
  });

  if (!emailRes.ok) {
    return { statusCode: 500, body: JSON.stringify({ error: 'EMAIL_FAILED' }) };
  }

  return { statusCode: 200, body: JSON.stringify({ ok: true }) };
};