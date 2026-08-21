// /setup -- record the verified role and post the verification panel.

import { listDomains, setVerifiedRole } from '../db.js';
import {
  ButtonStyle,
  ComponentType,
  ephemeral,
  isServerManager,
  postMessage,
} from '../lib/discord.js';

/**
 * Reads a named option off a command interaction.
 *
 * @param {object} interaction The command interaction.
 * @param {string} name The option name.
 * @return {*} The option value, or undefined.
 */
function option(interaction, name) {
  return (interaction.data?.options ?? []).find((entry) => entry.name === name)?.value;
}

/**
 * Builds the panel message that lives in the verification channel.
 *
 * @param {Array<{pattern: string}>} domains The guild's allowlist.
 * @return {object} A message create payload.
 */
export function panelMessage(domains) {
  const accepted = domains.length
    ? domains.map((row) => `\`@${row.pattern}\``).join(', ')
    : 'none configured yet';
  return {
    embeds: [{
      title: 'Verify your email',
      description:
        'Press the button below and enter your school email address. ' +
        'You will get a six-digit code by email; type it back in and you are in.\n\n' +
        `**Accepted domains:** ${accepted}\n\n` +
        'Your address is never shown in this server, and only a salted hash of it is stored.',
      color: 0x003594,
    }],
    components: [{
      type: ComponentType.ACTION_ROW,
      components: [{
        type: ComponentType.BUTTON,
        style: ButtonStyle.PRIMARY,
        label: 'Verify',
        custom_id: 'verify:start',
        emoji: { name: '✉️' },
      }],
    }],
  };
}

/**
 * Handles `/setup`.
 *
 * @param {object} interaction The command interaction.
 * @param {object} env The Worker environment.
 * @return {Promise<Response>} The interaction response.
 */
export async function handleSetup(interaction, env) {
  if (!isServerManager(interaction)) {
    return ephemeral('You need the Manage Server permission to do that.');
  }

  const roleId = option(interaction, 'role');
  const channelId = option(interaction, 'channel') ?? interaction.channel_id;

  await setVerifiedRole(env.DB, interaction.guild_id, roleId);
  const domains = await listDomains(env.DB, interaction.guild_id);

  try {
    await postMessage(env, channelId, panelMessage(domains));
  } catch (error) {
    console.error(`panel post failed in guild ${interaction.guild_id}: ${error.message}`);
    return ephemeral(
      `Saved <@&${roleId}> as the verified role, but I could not post in <#${channelId}>. ` +
      'Check that I can send messages and embed links there, then run `/setup` again.',
    );
  }

  const warning = domains.length
    ? ''
    : '\n\nNo domains are allowed yet, so nobody can verify. Add one with `/domain add pitt.edu`.';
  return ephemeral(
    `Verified role set to <@&${roleId}> and the panel is up in <#${channelId}>.` +
    '\n\nMake sure my role sits **above** that role in Server Settings, or I will not be able to assign it.' +
    warning,
  );
}
