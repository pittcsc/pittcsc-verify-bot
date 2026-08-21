// /domain add | remove | list -- the allowlist, editable without a redeploy.

import { addDomain, listDomains, removeDomain } from '../db.js';
import { ephemeral, isServerManager } from '../lib/discord.js';
import { normalizePattern } from '../lib/domains.js';

/**
 * Reads a named option out of a subcommand.
 *
 * @param {object} sub The subcommand option object.
 * @param {string} name The option name.
 * @return {*} The option value, or undefined.
 */
function option(sub, name) {
  return (sub.options ?? []).find((entry) => entry.name === name)?.value;
}

/**
 * Renders the allowlist as a bullet list.
 *
 * @param {Array<{pattern: string, role_id: ?string}>} domains The allowlist.
 * @return {string} A message body.
 */
function renderList(domains) {
  if (domains.length === 0) {
    return 'No domains are allowed yet. Add one with `/domain add domain:pitt.edu`.';
  }
  const lines = domains.map((row) => {
    const role = row.role_id ? ` -> <@&${row.role_id}>` : '';
    return `- \`@${row.pattern}\`${role}`;
  });
  return `Allowed domains:\n${lines.join('\n')}`;
}

/**
 * Handles `/domain`.
 *
 * @param {object} interaction The command interaction.
 * @param {object} env The Worker environment.
 * @return {Promise<Response>} The interaction response.
 */
export async function handleDomain(interaction, env) {
  if (!isServerManager(interaction)) {
    return ephemeral('You need the Manage Server permission to do that.');
  }

  const guildId = interaction.guild_id;
  const sub = interaction.data.options[0];

  if (sub.name === 'list') {
    return ephemeral(renderList(await listDomains(env.DB, guildId)));
  }

  const pattern = normalizePattern(option(sub, 'domain'));
  if (!pattern) {
    return ephemeral(
      'That is not a usable domain. Give me something like `pitt.edu`, `ccac.edu` or `*.edu`.',
    );
  }

  if (sub.name === 'add') {
    const roleId = option(sub, 'role') ?? null;
    await addDomain(env.DB, guildId, pattern, roleId);
    const role = roleId ? ` Members from it will get <@&${roleId}>.` : '';
    return ephemeral(`\`@${pattern}\` is now allowed.${role}`);
  }

  if (sub.name === 'remove') {
    const removed = await removeDomain(env.DB, guildId, pattern);
    return ephemeral(
      removed
        ? `\`@${pattern}\` is no longer allowed. Members who already verified keep their role.`
        : `\`@${pattern}\` was not on the list.`,
    );
  }

  return ephemeral('Unknown subcommand.');
}
