// Discord constants, interaction response builders, and the handful of REST
// calls the bot makes. Deliberately not discord.js -- that library assumes a
// Node runtime and a gateway connection, and this bot has neither.

const DEFAULT_API = 'https://discord.com/api/v10';

/**
 * Resolves the Discord API base.
 *
 * Overridable so an integration test can point the bot at a mock instead of
 * the real API. Unset everywhere except in tests.
 *
 * @param {object} env The Worker environment.
 * @return {string} The API base URL.
 */
function apiBase(env) {
  return env.DISCORD_API_BASE || DEFAULT_API;
}

export const InteractionType = {
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
  MODAL_SUBMIT: 5,
};

export const ResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE: 4,
  MODAL: 9,
};

export const ComponentType = {
  ACTION_ROW: 1,
  BUTTON: 2,
  TEXT_INPUT: 4,
};

export const ButtonStyle = {
  PRIMARY: 1,
  SUCCESS: 3,
};

const EPHEMERAL = 64;

const PERMISSION_MANAGE_GUILD = 1n << 5n;
const PERMISSION_ADMINISTRATOR = 1n << 3n;

/**
 * Wraps a payload as a Worker JSON response.
 *
 * @param {object} body The interaction response body.
 * @return {Response} A JSON response.
 */
export function json(body) {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Builds an ephemeral text reply, optionally with components attached.
 *
 * Every reply this bot sends is ephemeral so an address never lands in a
 * channel where anyone else can read it.
 *
 * @param {string} content The message body.
 * @param {Array<object>} [components] Optional action rows.
 * @return {Response} A JSON interaction response.
 */
export function ephemeral(content, components) {
  return json({
    type: ResponseType.CHANNEL_MESSAGE,
    data: {
      content,
      flags: EPHEMERAL,
      // Role and user mentions render as names without pinging anyone.
      allowed_mentions: { parse: [] },
      ...(components ? { components } : {}),
    },
  });
}

/**
 * Builds a modal response.
 *
 * @param {object} params Modal parameters.
 * @param {string} params.customId The modal's custom_id.
 * @param {string} params.title The modal title.
 * @param {Array<object>} params.inputs Text input components.
 * @return {Response} A JSON interaction response.
 */
export function modal({ customId, title, inputs }) {
  return json({
    type: ResponseType.MODAL,
    data: {
      custom_id: customId,
      title,
      components: inputs.map((input) => ({
        type: ComponentType.ACTION_ROW,
        components: [{ type: ComponentType.TEXT_INPUT, ...input }],
      })),
    },
  });
}

/**
 * Builds a single-button action row.
 *
 * @param {object} params Button parameters.
 * @param {string} params.customId The button's custom_id.
 * @param {string} params.label The button label.
 * @param {number} [params.style] A ButtonStyle value.
 * @param {string} [params.emoji] An optional unicode emoji.
 * @return {Array<object>} One action row.
 */
export function buttonRow({ customId, label, style = ButtonStyle.PRIMARY, emoji }) {
  return [{
    type: ComponentType.ACTION_ROW,
    components: [{
      type: ComponentType.BUTTON,
      style,
      label,
      custom_id: customId,
      ...(emoji ? { emoji: { name: emoji } } : {}),
    }],
  }];
}

/**
 * Reads a text input value out of a modal submission.
 *
 * @param {object} interaction The modal submit interaction.
 * @param {string} customId The input's custom_id.
 * @return {string} The submitted value, or an empty string.
 */
export function modalValue(interaction, customId) {
  for (const row of interaction.data?.components ?? []) {
    for (const component of row.components ?? []) {
      if (component.custom_id === customId) return component.value ?? '';
    }
  }
  return '';
}

/**
 * Reads a named option off a command interaction or one of its subcommands.
 *
 * Both carry the same `options` array, so one reader covers every command.
 *
 * @param {object} container An interaction's `data`, or a subcommand option.
 * @param {string} name The option name.
 * @return {*} The option value, or undefined when absent.
 */
export function optionValue(container, name) {
  return (container?.options ?? []).find((entry) => entry.name === name)?.value;
}

/**
 * Checks whether the invoking member may run an admin command.
 *
 * Discord's `default_member_permissions` is a client-side convenience that a
 * server can override, so the gate is re-checked here on every call.
 *
 * @param {object} interaction The interaction payload.
 * @return {boolean} True when the member manages the server.
 */
export function isServerManager(interaction) {
  const raw = interaction?.member?.permissions;
  if (!raw) return false;
  let bits;
  try {
    bits = BigInt(raw);
  } catch {
    return false;
  }
  return (bits & (PERMISSION_MANAGE_GUILD | PERMISSION_ADMINISTRATOR)) !== 0n;
}

/**
 * Calls the Discord REST API as the bot.
 *
 * @param {object} env The Worker environment.
 * @param {string} method The HTTP method.
 * @param {string} path An API path beginning with a slash.
 * @param {object} [body] An optional JSON body.
 * @return {Promise<object|null>} The parsed response, or null for 204s.
 */
export async function api(env, method, path, body) {
  const response = await fetch(`${apiBase(env)}${path}`, {
    method,
    headers: {
      authorization: `Bot ${env.DISCORD_TOKEN}`,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Discord ${method} ${path} -> ${response.status}: ${text}`);
  }
  if (response.status === 204) return null;
  return response.json().catch(() => null);
}

/**
 * Grants a role to a member.
 *
 * @param {object} env The Worker environment.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @param {string} roleId The role to add.
 * @return {Promise<void>} Resolves once the role is added.
 */
export async function addRole(env, guildId, userId, roleId) {
  await api(env, 'PUT', `/guilds/${guildId}/members/${userId}/roles/${roleId}`);
}

/**
 * Removes a role from a member, tolerating a member who already left.
 *
 * @param {object} env The Worker environment.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @param {string} roleId The role to remove.
 * @return {Promise<void>} Resolves once the role is gone.
 */
export async function removeRole(env, guildId, userId, roleId) {
  try {
    await api(env, 'DELETE', `/guilds/${guildId}/members/${userId}/roles/${roleId}`);
  } catch (error) {
    if (!String(error.message).includes('-> 404')) throw error;
  }
}

/**
 * Posts a message to a channel.
 *
 * @param {object} env The Worker environment.
 * @param {string} channelId The target channel.
 * @param {object} payload A message create payload.
 * @return {Promise<object|null>} The created message.
 */
export function postMessage(env, channelId, payload) {
  return api(env, 'POST', `/channels/${channelId}/messages`, payload);
}
