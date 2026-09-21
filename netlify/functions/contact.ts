import type { Handler } from '@netlify/functions';

export const handler: Handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

  const body = JSON.parse(event.body || '{}');
  const { name, email, message } = body;
  const turnstileToken = body['cf-turnstile-response'];

  const verifyRes = await fetch(
    'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: process.env.TURNSTILE_SECRET_KEY,
        response: turnstileToken,
      }),
    }
  );

  const { success } = await verifyRes.json();
  if (!success) return { statusCode: 400, body: JSON.stringify({ error: 'Captcha non valido' }) };

  // Qui invii l'email (Resend, Nodemailer, ecc.)
  // await sendEmail({ name, email, message });

  return { statusCode: 200, body: JSON.stringify({ ok: true }) };
};