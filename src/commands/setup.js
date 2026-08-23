// /setup -- record the verified role and post the verification panel.

import { listDomains, setVerifiedRole } from '../db.js';
import { buttonRow, ephemeral, optionValue, postMessage } from '../lib/discord.js';
import { describeDomains } from '../lib/domains.js';
import { START_BUTTON_ID } from '../flow/requestCode.js';

/**
 * Builds the panel message that lives in the verification channel.
 *
 * @param {Array<{pattern: string}>} domains The guild's allowlist.
 * @return {object} A message create payload.
 */
function panelMessage(domains) {
  return {
    embeds: [{
      title: 'Verify your email',
      description:
        'Press the button below and enter your school email address. ' +
        'You will get a six-digit code by email; type it back in and you are in.\n\n' +
        `**Accepted domains:** ${describeDomains(domains)}\n\n` +
        'Your address is never shown in this server, and only a salted hash of it is stored.',
      color: 0x003594,
    }],
    components: buttonRow({ customId: START_BUTTON_ID, label: 'Verify', emoji: '✉️' }),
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
  const roleId = optionValue(interaction.data, 'role');
  const channelId = optionValue(interaction.data, 'channel') ?? interaction.channel_id;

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
