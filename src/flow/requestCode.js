// Step one: the member submits an address, and we mail them a code.

import {
  CODE_TTL_MS,
  CODE_TTL_MINUTES,
  MAX_SENDS_PER_HOUR,
  countRecentSends,
  findByEmailHash,
  getVerification,
  listDomains,
  savePending,
} from '../db.js';
import { api, buttonRow, ephemeral, modal, ButtonStyle } from '../lib/discord.js';
import { describeDomains, findAllowRule, maskEmail, normalizeEmail } from '../lib/domains.js';
import { generateCode, hashCode, hashEmail } from '../lib/hash.js';
import { sendVerificationCode } from '../lib/email.js';
import { CODE_MODAL_ID } from './submitCode.js';

export const EMAIL_MODAL_ID = 'verify:email';
export const EMAIL_INPUT_ID = 'address';
export const START_BUTTON_ID = 'verify:start';
export const NOT_SET_UP = 'Verification is not set up yet. A server admin needs to run `/domain add`.';

/**
 * Builds the modal that asks for an address.
 *
 * @param {Array<{pattern: string}>} domains The guild's allowlist, used for the
 *   placeholder so the member can see what is accepted before they type.
 * @return {object} Modal parameters for `modal()`.
 */
export function emailModal(domains) {
  const example = domains.find((row) => !row.pattern.startsWith('*.'))?.pattern ?? 'pitt.edu';
  return {
    customId: EMAIL_MODAL_ID,
    title: 'Verify your email',
    inputs: [{
      custom_id: EMAIL_INPUT_ID,
      label: 'School email address',
      style: 1,
      min_length: 5,
      max_length: 254,
      required: true,
      placeholder: `you@${example}`,
    }],
  };
}

/**
 * Resolves the server's display name for the email.
 *
 * An HTTP interaction does not reliably carry `guild.name`, so fall back to
 * asking the API. Getting this wrong produces a subject line reading "Your
 * this server verification code", which looks broken and reads as spam.
 *
 * @param {object} env The Worker environment.
 * @param {object} interaction The interaction payload.
 * @return {Promise<string>} The guild name, or a neutral fallback.
 */
async function resolveGuildName(env, interaction) {
  const inline = interaction.guild?.name;
  if (inline) return inline;
  try {
    const guild = await api(env, 'GET', `/guilds/${interaction.guild_id}`);
    return guild?.name || 'your server';
  } catch (error) {
    console.error(`guild lookup failed for ${interaction.guild_id}: ${error.message}`);
    return 'your server';
  }
}

/**
 * Opens the address modal, unless the member is already verified.
 *
 * Step one of the flow lives beside step two rather than in the router, so the
 * router only dispatches and the "not set up yet" precondition has one home.
 *
 * @param {object} interaction The interaction that started the flow.
 * @param {object} env The Worker environment.
 * @return {Promise<Response>} The interaction response.
 */
export async function startVerification(interaction, env) {
  const [existing, domains] = await Promise.all([
    getVerification(env.DB, interaction.guild_id, interaction.member.user.id),
    listDomains(env.DB, interaction.guild_id),
  ]);

  if (existing) {
    return ephemeral(
      'You are already verified here. If you need to switch to a different address, ask a moderator to run `/unverify` on you first.',
    );
  }
  if (domains.length === 0) return ephemeral(NOT_SET_UP);
  return modal(emailModal(domains));
}

/**
 * Handles the address modal: validates, rate limits, stores a hashed code, and
 * queues the email.
 *
 * The Brevo call is handed to `ctx.waitUntil` rather than awaited. Discord
 * closes the interaction after three seconds, and a slow mail API should delay
 * the confirmation, not lose it.
 *
 * @param {object} interaction The modal submit interaction.
 * @param {object} env The Worker environment.
 * @param {object} ctx The Worker execution context.
 * @param {string} raw The submitted address.
 * @return {Promise<Response>} The interaction response.
 */
export async function handleEmailSubmit(interaction, env, ctx, raw) {
  const guildId = interaction.guild_id;
  const userId = interaction.member.user.id;
  const now = Date.now();

  // Parse first: it is pure and free, and a malformed address should not cost
  // a database round trip.
  const parsed = normalizeEmail(raw);
  if (!parsed) {
    return ephemeral('That does not look like an email address. Try again.');
  }

  // These three reads are independent of one another, and this is the longest
  // chain standing between the member and Discord's three-second deadline.
  const emailHash = await hashEmail(env.EMAIL_HASH_PEPPER, parsed.email);
  const [domains, owner, recentSends] = await Promise.all([
    listDomains(env.DB, guildId),
    findByEmailHash(env.DB, guildId, emailHash),
    countRecentSends(env.DB, guildId, userId, now),
  ]);

  if (domains.length === 0) return ephemeral(NOT_SET_UP);

  const rule = findAllowRule(parsed.domain, domains);
  if (!rule) {
    return ephemeral(
      `\`@${parsed.domain}\` is not on the list for this server. Accepted: ${describeDomains(domains)}.`,
    );
  }

  if (owner && owner.user_id !== userId) {
    return ephemeral(
      'That address is already linked to a different Discord account. ' +
      'Ask a moderator to run `/unverify` on the old account if it belongs to you.',
    );
  }

  if (recentSends >= MAX_SENDS_PER_HOUR) {
    return ephemeral(
      `You have requested ${MAX_SENDS_PER_HOUR} codes in the past hour. Wait a bit before trying again.`,
    );
  }

  const code = generateCode();
  const masked = maskEmail(parsed.email);
  await savePending(env.DB, {
    guildId,
    userId,
    emailHash,
    masked,
    domain: parsed.domain,
    codeHash: await hashCode(env.EMAIL_HASH_PEPPER, guildId, userId, code),
    expiresAt: now + CODE_TTL_MS,
    now,
  });

  ctx.waitUntil(
    resolveGuildName(env, interaction).then((guildName) => sendVerificationCode(env, {
      to: parsed.email,
      code,
      guildName,
      domain: parsed.domain,
      expiryMinutes: CODE_TTL_MINUTES,
    })).catch((error) => {
      // Never log the address itself, only that a send failed.
      console.error(`verification send failed for guild ${guildId}: ${error.message}`);
    }),
  );

  return ephemeral(
    `Code sent to \`${masked}\`. It expires in ${CODE_TTL_MINUTES} minutes.\n` +
    'Check your spam folder if it does not show up, then press the button below.',
    buttonRow({ customId: CODE_MODAL_ID, label: 'Enter code', style: ButtonStyle.SUCCESS }),
  );
}
