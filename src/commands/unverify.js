// /unverify -- an admin escape hatch for a lost account or a wrong address.

import { forgetMember, getVerification } from '../db.js';
import { ephemeral, isServerManager, removeRole } from '../lib/discord.js';

/**
 * Handles `/unverify`.
 *
 * @param {object} interaction The command interaction.
 * @param {object} env The Worker environment.
 * @return {Promise<Response>} The interaction response.
 */
export async function handleUnverify(interaction, env) {
  if (!isServerManager(interaction)) {
    return ephemeral('You need the Manage Server permission to do that.');
  }

  const guildId = interaction.guild_id;
  const targetId = (interaction.data.options ?? []).find((entry) => entry.name === 'user')?.value;
  const record = await getVerification(env.DB, guildId, targetId);

  await forgetMember(env.DB, guildId, targetId);

  if (record?.granted_role_id) {
    try {
      await removeRole(env, guildId, targetId, record.granted_role_id);
    } catch (error) {
      console.error(`role removal failed in guild ${guildId}: ${error.message}`);
      return ephemeral(
        `Cleared <@${targetId}>'s record, but could not take <@&${record.granted_role_id}> back. Remove it by hand.`,
      );
    }
  }

  return ephemeral(
    record
      ? `Cleared <@${targetId}>'s verification. Their address is free to use again.`
      : `<@${targetId}> was not verified. Cleared any pending code anyway.`,
  );
}
