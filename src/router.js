// Dispatches an already-verified interaction to the right handler.

import { getVerification, listDomains } from './db.js';
import { handleDomain } from './commands/domain.js';
import { handleSetup } from './commands/setup.js';
import { handleUnverify } from './commands/unverify.js';
import {
  CODE_INPUT_ID,
  CODE_MODAL_ID,
  codeModal,
  handleCodeSubmit,
} from './flow/submitCode.js';
import {
  EMAIL_INPUT_ID,
  EMAIL_MODAL_ID,
  emailModal,
  handleEmailSubmit,
} from './flow/requestCode.js';
import {
  InteractionType,
  ResponseType,
  ephemeral,
  json,
  modal,
  modalValue,
} from './lib/discord.js';

/**
 * Opens the address modal, unless the member is already verified.
 *
 * @param {object} interaction The interaction that started the flow.
 * @param {object} env The Worker environment.
 * @return {Promise<Response>} The interaction response.
 */
async function startVerification(interaction, env) {
  const guildId = interaction.guild_id;
  const userId = interaction.member.user.id;

  const existing = await getVerification(env.DB, guildId, userId);
  if (existing) {
    return ephemeral(
      'You are already verified here. If you need to switch to a different address, ask a moderator to run `/unverify` on you first.',
    );
  }

  const domains = await listDomains(env.DB, guildId);
  if (domains.length === 0) {
    return ephemeral('Verification is not set up yet. A server admin needs to run `/domain add`.');
  }
  return modal(emailModal(domains));
}

/**
 * Routes one interaction.
 *
 * @param {object} interaction The interaction payload.
 * @param {object} env The Worker environment.
 * @param {object} ctx The Worker execution context.
 * @return {Promise<Response>} The interaction response.
 */
export async function route(interaction, env, ctx) {
  if (interaction.type === InteractionType.PING) {
    return json({ type: ResponseType.PONG });
  }

  // Everything below needs a guild member: the bot has nothing useful to say
  // in a DM, and `interaction.member` is absent there.
  if (!interaction.guild_id || !interaction.member?.user?.id) {
    return ephemeral('Run this inside the server you want to be verified in.');
  }

  if (interaction.type === InteractionType.APPLICATION_COMMAND) {
    switch (interaction.data.name) {
      case 'verify':
        return startVerification(interaction, env);
      case 'setup':
        return handleSetup(interaction, env);
      case 'domain':
        return handleDomain(interaction, env);
      case 'unverify':
        return handleUnverify(interaction, env);
      default:
        return ephemeral('Unknown command.');
    }
  }

  if (interaction.type === InteractionType.MESSAGE_COMPONENT) {
    switch (interaction.data.custom_id) {
      case 'verify:start':
        return startVerification(interaction, env);
      case 'verify:code':
        return modal(codeModal);
      default:
        return ephemeral('That button is no longer in use.');
    }
  }

  if (interaction.type === InteractionType.MODAL_SUBMIT) {
    switch (interaction.data.custom_id) {
      case EMAIL_MODAL_ID:
        return handleEmailSubmit(interaction, env, ctx, modalValue(interaction, EMAIL_INPUT_ID));
      case CODE_MODAL_ID:
        return handleCodeSubmit(interaction, env, modalValue(interaction, CODE_INPUT_ID));
      default:
        return ephemeral('That form is no longer in use.');
    }
  }

  return ephemeral('I do not know how to handle that.');
}
