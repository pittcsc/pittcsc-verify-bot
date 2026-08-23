// Step two: the member submits the code, and we hand out the role.

import {
  MAX_CODE_ATTEMPTS,
  bumpAttempts,
  clearPending,
  getGuildConfig,
  getPending,
  listDomains,
  markVerified,
} from '../db.js';
import { addRole, ephemeral } from '../lib/discord.js';
import { findAllowRule } from '../lib/domains.js';
import { hashCode, timingSafeEqual } from '../lib/hash.js';

export const CODE_MODAL_ID = 'verify:code';
export const CODE_INPUT_ID = 'code';

/** Modal parameters for the six-digit code prompt. */
export const codeModal = {
  customId: CODE_MODAL_ID,
  title: 'Enter your code',
  inputs: [{
    custom_id: CODE_INPUT_ID,
    label: 'Six-digit code from your email',
    style: 1,
    min_length: 6,
    max_length: 6,
    required: true,
    placeholder: '123456',
  }],
};

/**
 * Handles the code modal: checks the code, then grants the role.
 *
 * @param {object} interaction The modal submit interaction.
 * @param {object} env The Worker environment.
 * @param {string} raw The submitted code.
 * @return {Promise<Response>} The interaction response.
 */
export async function handleCodeSubmit(interaction, env, raw) {
  const guildId = interaction.guild_id;
  const userId = interaction.member.user.id;
  const now = Date.now();

  // All three reads key off the guild and member alone, so none of them has to
  // wait on another.
  const [pending, config, domains] = await Promise.all([
    getPending(env.DB, guildId, userId),
    getGuildConfig(env.DB, guildId),
    listDomains(env.DB, guildId),
  ]);

  if (!pending) {
    return ephemeral('There is no code waiting for you. Start over with `/verify`.');
  }
  if (pending.expires_at < now) {
    await clearPending(env.DB, guildId, userId);
    return ephemeral('That code expired. Start over with `/verify` to get a new one.');
  }

  const submitted = String(raw ?? '').trim();
  const candidate = await hashCode(env.EMAIL_HASH_PEPPER, guildId, userId, submitted);
  if (!timingSafeEqual(candidate, pending.code_hash)) {
    // Decide before writing: on the last guess the row is deleted outright,
    // rather than incremented and then immediately removed.
    const left = MAX_CODE_ATTEMPTS - pending.attempts - 1;
    if (left <= 0) {
      await clearPending(env.DB, guildId, userId);
      return ephemeral('Too many wrong guesses. Start over with `/verify` to get a new code.');
    }
    await bumpAttempts(env.DB, guildId, userId);
    return ephemeral(`That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
  }

  const rule = findAllowRule(pending.domain, domains);
  const roleId = rule?.role_id ?? config?.verified_role_id ?? null;

  if (!roleId) {
    return ephemeral(
      'Your address checks out, but no verified role is configured. Ask an admin to run `/setup`.',
    );
  }

  try {
    await addRole(env, guildId, userId, roleId);
  } catch (error) {
    console.error(`role grant failed in guild ${guildId}: ${error.message}`);
    return ephemeral(
      'Your address checks out, but I could not assign the role. ' +
      "An admin needs to move my role above it in Server Settings, then run `/verify` again.",
    );
  }

  await markVerified(env.DB, {
    guildId,
    userId,
    emailHash: pending.email_hash,
    domain: pending.domain,
    roleId,
    now,
  });

  return ephemeral(`You are verified. <@&${roleId}> is yours. Welcome in.`);
}
