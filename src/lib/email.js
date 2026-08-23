// Verification mail. Two interchangeable transports sit behind one function so
// the flow code never has to care which one is live: set MAIL_PROVIDER to
// "brevo" (the default) or "ses".

import { AwsClient } from 'aws4fetch';

const DEFAULT_BREVO_URL = 'https://api.brevo.com/v3/smtp/email';

/**
 * Strips surrounding whitespace from a credential.
 *
 * @param {string} value A secret read from the environment.
 * @return {string} The trimmed value.
 */
function clean(value) {
  return String(value ?? '').trim();
}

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
 * Deliberately contains no links or images. Nothing for a recipient to click
 * means nothing for a filter to distrust, and it keeps the message honest:
 * the only action is typing the code back into Discord.
 *
 * @param {object} params Template parameters.
 * @param {string} params.code The six-digit code.
 * @param {string} params.guildName The server the code was requested from.
 * @param {string} params.domain The email domain being verified.
 * @param {number} params.expiryMinutes Minutes until the code expires.
 * @return {string} The HTML body.
 */
function renderCodeEmail({ code, guildName, domain, expiryMinutes }) {
  const server = escapeHtml(guildName);
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f6f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1a1a1a;line-height:1.55;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;">
      <p style="margin:0 0 20px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#003594;font-weight:700;">${server}</p>
      <p style="margin:0 0 16px;font-size:16px;">Hey, thanks for joining <strong>${server}</strong> on Discord.</p>
      <p style="margin:0 0 24px;font-size:15px;color:#444;">We keep the server for students only, so we just need to check that this <strong>@${escapeHtml(domain)}</strong> address is really yours. Here is your code:</p>
      <p style="margin:0 0 24px;font-size:34px;font-weight:700;letter-spacing:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#003594;">${code}</p>
      <p style="margin:0 0 20px;font-size:15px;color:#444;">Head back to Discord, press <strong>Enter code</strong>, and you are in. It expires in ${expiryMinutes} minutes.</p>
      <p style="margin:0;padding-top:18px;border-top:1px solid #e8ebef;font-size:13px;color:#7b848f;">Did not do this? Someone probably mistyped their address. You can ignore this email safely, and nothing happens without the code.</p>
    </div>
  </body>
</html>`;
}

/**
 * Renders the plain-text alternative.
 *
 * An HTML-only message is itself a spam signal; every legitimate mailer sends
 * both parts.
 *
 * @param {object} params Template parameters.
 * @param {string} params.code The six-digit code.
 * @param {string} params.guildName The requesting server's name.
 * @param {string} params.domain The email domain being verified.
 * @param {number} params.expiryMinutes Minutes until the code expires.
 * @return {string} The plain-text body.
 */
function renderCodeText({ code, guildName, domain, expiryMinutes }) {
  return [
    `Hey, thanks for joining ${guildName} on Discord.`,
    '',
    `We keep the server for students only, so we just need to check that this`,
    `@${domain} address is really yours. Here is your code:`,
    '',
    `    ${code}`,
    '',
    `Head back to Discord, press "Enter code", and you are in.`,
    `It expires in ${expiryMinutes} minutes.`,
    '',
    'Did not do this? Someone probably mistyped their address. You can ignore',
    'this email safely, and nothing happens without the code.',
  ].join('\n');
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
      'api-key': clean(env.BREVO_API_KEY),
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: message.senderName, email: message.senderEmail },
      to: [{ email: message.to }],
      replyTo: { name: message.senderName, email: message.replyTo },
      subject: message.subject,
      htmlContent: message.html,
      textContent: message.text,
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
  const region = clean(env.AWS_REGION) || 'us-east-1';
  const endpoint = env.SES_ENDPOINT || `https://email.${region}.amazonaws.com`;

  // Trim the credentials. A secret pasted into a prompt easily picks up a
  // trailing newline, and AWS rejects the whole request with an opaque
  // "Invalid key=value pair in Authorization header" rather than saying the
  // key is malformed.
  const client = new AwsClient({
    accessKeyId: clean(env.AWS_ACCESS_KEY_ID),
    secretAccessKey: clean(env.AWS_SECRET_ACCESS_KEY),
    ...(env.AWS_SESSION_TOKEN ? { sessionToken: clean(env.AWS_SESSION_TOKEN) } : {}),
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
          Body: {
            Html: { Charset: 'UTF-8', Data: message.html },
            Text: { Charset: 'UTF-8', Data: message.text },
          },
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
 * @param {string} params.domain The email domain being verified.
 * @param {number} params.expiryMinutes Minutes until expiry.
 * @return {Promise<void>} Resolves when the provider accepts the message.
 */
export async function sendVerificationCode(env, { to, code, guildName, domain, expiryMinutes }) {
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
    html: renderCodeEmail({ code, guildName, domain, expiryMinutes }),
    text: renderCodeText({ code, guildName, domain, expiryMinutes }),
  });
}
