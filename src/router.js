// Dispatches an already-verified interaction to the right handler.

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
  START_BUTTON_ID,
  handleEmailSubmit,
  startVerification,
} from './flow/requestCode.js';
import {
  InteractionType,
  ResponseType,
  ephemeral,
  isServerManager,
  json,
  modal,
  modalValue,
} from './lib/discord.js';

/** Commands only a server manager may run. */
const MANAGER_ONLY = new Set(['setup', 'domain', 'unverify']);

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
    // Gate once, here, so a new admin command cannot ship ungated by omission.
    if (MANAGER_ONLY.has(interaction.data.name) && !isServerManager(interaction)) {
      return ephemeral('You need the Manage Server permission to do that.');
    }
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
      case START_BUTTON_ID:
        return startVerification(interaction, env);
      case CODE_MODAL_ID:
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
