// Verification mail. Two interchangeable transports sit behind one function so
// the flow code never has to care which one is live: set MAIL_PROVIDER to
// "brevo" (the default) or "ses".

import { AwsClient } from 'aws4fetch';

const DEFAULT_BREVO_URL = 'https://api.brevo.com/v3/smtp/email';

/**
 * Escapes the few characters that matter inside an HTML text node.
 *
 * @param {string} value Untrusted text.
 * @return {string} Escaped text.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Renders the verification code email.
 *
 * @param {object} params Template parameters.
 * @param {string} params.code The six-digit code.
 * @param {string} params.guildName The server the code was requested from.
 * @param {number} params.expiryMinutes Minutes until the code expires.
 * @return {string} The HTML body.
 */
function renderCodeEmail({ code, guildName, expiryMinutes }) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1a1a1a;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;">
      <p style="margin:0 0 16px;font-size:16px;">Someone asked to verify this address in <strong>${escapeHtml(guildName)}</strong> on Discord.</p>
      <p style="margin:0 0 8px;font-size:14px;color:#555;">Your verification code:</p>
      <p style="margin:0 0 24px;font-size:36px;font-weight:700;letter-spacing:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${code}</p>
      <p style="margin:0 0 16px;font-size:14px;color:#555;">It expires in ${expiryMinutes} minutes. Head back to Discord and press <strong>Enter code</strong>.</p>
      <p style="margin:0;font-size:13px;color:#888;">If this was not you, ignore this email. Nothing happens without the code.</p>
    </div>
  </body>
</html>`;
}

/**
 * Sends through Brevo's transactional API.
 *
 * @param {object} env The Worker environment.
 * @param {object} message The rendered message.
 * @return {Promise<void>} Resolves when Brevo accepts it.
 */
async function sendViaBrevo(env, message) {
  const response = await fetch(env.BREVO_SEND_URL || DEFAULT_BREVO_URL, {
    method: 'POST',
    headers: {
      'api-key': env.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: message.senderName, email: message.senderEmail },
      to: [{ email: message.to }],
      replyTo: { name: message.senderName, email: message.replyTo },
      subject: message.subject,
      htmlContent: message.html,
    }),
  });
  if (!response.ok) {
    throw new Error(`Brevo ${response.status}: ${await response.text().catch(() => '')}`);
  }
}

/**
 * Sends through the Amazon SES v2 API.
 *
 * SES is signed with SigV4, and its signing name is `ses` even though the host
 * is `email.<region>.amazonaws.com`. aws4fetch would otherwise infer `email`
 * from the hostname and every request would come back as a signature mismatch,
 * so the service is pinned here.
 *
 * @param {object} env The Worker environment.
 * @param {object} message The rendered message.
 * @return {Promise<void>} Resolves when SES accepts it.
 */
async function sendViaSes(env, message) {
  const region = env.AWS_REGION || 'us-east-1';
  const endpoint = env.SES_ENDPOINT || `https://email.${region}.amazonaws.com`;

  const client = new AwsClient({
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
    service: 'ses',
    region,
  });

  const response = await client.fetch(`${endpoint}/v2/email/outbound-emails`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      FromEmailAddress: `${message.senderName} <${message.senderEmail}>`,
      Destination: { ToAddresses: [message.to] },
      ReplyToAddresses: [message.replyTo],
      Content: {
        Simple: {
          Subject: { Charset: 'UTF-8', Data: message.subject },
          Body: { Html: { Charset: 'UTF-8', Data: message.html } },
        },
      },
    }),
  });
  if (!response.ok) {
    throw new Error(`SES ${response.status}: ${await response.text().catch(() => '')}`);
  }
}

const TRANSPORTS = { brevo: sendViaBrevo, ses: sendViaSes };

/**
 * Sends a verification code to an address.
 *
 * @param {object} env The Worker environment.
 * @param {object} params Send parameters.
 * @param {string} params.to The recipient address.
 * @param {string} params.code The six-digit code.
 * @param {string} params.guildName The requesting server's name.
 * @param {number} params.expiryMinutes Minutes until expiry.
 * @return {Promise<void>} Resolves when the provider accepts the message.
 */
export async function sendVerificationCode(env, { to, code, guildName, expiryMinutes }) {
  const provider = (env.MAIL_PROVIDER || 'brevo').toLowerCase();
  const send = TRANSPORTS[provider];
  if (!send) {
    throw new Error(`Unknown MAIL_PROVIDER "${provider}". Use "brevo" or "ses".`);
  }
  await send(env, {
    to,
    senderName: env.MAIL_SENDER_NAME,
    senderEmail: env.MAIL_SENDER_EMAIL,
    replyTo: env.MAIL_REPLY_TO,
    subject: `Your ${guildName} verification code`,
    html: renderCodeEmail({ code, guildName, expiryMinutes }),
  });
}
