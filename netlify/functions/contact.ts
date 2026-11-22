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

function json(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

const ContactSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email().max(200),
  message: z.string().min(10).max(2000),
  'cf-turnstile-response': z.string().min(1),
});

export const handler: Handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    console.error('Contact: method not allowed', event.httpMethod);
    return json(405, { error: 'METHOD_NOT_ALLOWED' });
  }

  const contentType = (
    event.headers['content-type'] ??
    event.headers['Content-Type'] ??
    ''
  ).toLowerCase();

  if (!contentType.includes('application/json')) {
    console.error('Contact: unsupported content-type', contentType);
    return json(415, { error: 'UNSUPPORTED_MEDIA_TYPE' });
  }

  const ip = event.headers['x-forwarded-for'] ?? 'unknown';
  if (!checkRateLimit(ip)) {
    console.warn('Contact: rate limited');
    return json(429, { error: 'RATE_LIMITED' });
  }

  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body ?? '', 'base64').toString('utf8')
    : event.body ?? '{}';

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch (err) {
    console.error('Contact: invalid JSON', err);
    return json(400, { error: 'INVALID_DATA' });
  }

  const parsed = ContactSchema.safeParse(body);
  if (!parsed.success) {
    console.error('Contact: invalid payload', parsed.error.issues);
    return json(400, { error: 'INVALID_DATA' });
  }

  const { name, email, message, 'cf-turnstile-response': turnstileToken } = parsed.data;

  if (!process.env.TURNSTILE_SECRET_KEY) {
    console.error('Contact: TURNSTILE_SECRET_KEY is not set');
    return json(500, { error: 'SERVER_MISCONFIGURED' });
  }

  let verifyData: { success: boolean; 'error-codes'?: string[] };
  try {
    const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: process.env.TURNSTILE_SECRET_KEY,
        response: turnstileToken,
      }),
    });
    verifyData = await verifyRes.json();
  } catch (err) {
    console.error('Contact: Turnstile request failed', err);
    return json(502, { error: 'CAPTCHA_FAILED' });
  }

  if (!verifyData.success) {
    console.error('Contact: Turnstile verification failed', verifyData['error-codes']);
    return json(400, { error: 'CAPTCHA_FAILED' });
  }

  if (!process.env.RESEND_API_KEY) {
    console.error('Contact: RESEND_API_KEY is not set');
    return json(500, { error: 'SERVER_MISCONFIGURED' });
  }

  try {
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
      const emailError = await emailRes.text();
      console.error('Contact: Resend error', emailRes.status, emailError);
      return json(500, { error: 'EMAIL_FAILED' });
    }
  } catch (err) {
    console.error('Contact: Resend request failed', err);
    return json(502, { error: 'EMAIL_FAILED' });
  }

  console.log('Contact: message sent');
  return json(200, { ok: true });
};