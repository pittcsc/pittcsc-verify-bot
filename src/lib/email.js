// Brevo transactional send. Mirrors the request shape the SteelHacks site
// already uses, with a sender dedicated to this bot so its API key can be
// revoked on its own.

// Overridable so an integration test can point the bot at a local mail catcher.
const DEFAULT_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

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
 * Sends a verification code to an address.
 *
 * @param {object} env The Worker environment.
 * @param {object} params Send parameters.
 * @param {string} params.to The recipient address.
 * @param {string} params.code The six-digit code.
 * @param {string} params.guildName The requesting server's name.
 * @param {number} params.expiryMinutes Minutes until expiry.
 * @return {Promise<void>} Resolves when Brevo accepts the message.
 */
export async function sendVerificationCode(env, { to, code, guildName, expiryMinutes }) {
  const response = await fetch(env.BREVO_SEND_URL || DEFAULT_SEND_URL, {
    method: 'POST',
    headers: {
      'api-key': env.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: env.BREVO_SENDER_NAME, email: env.BREVO_SENDER_EMAIL },
      to: [{ email: to }],
      replyTo: { name: env.BREVO_SENDER_NAME, email: env.BREVO_REPLY_TO },
      subject: `Your ${guildName} verification code`,
      htmlContent: renderCodeEmail({ code, guildName, expiryMinutes }),
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Brevo ${response.status}: ${text}`);
  }
}
