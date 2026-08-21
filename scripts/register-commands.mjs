#!/usr/bin/env node
// Registers the slash commands with Discord.
//
//   DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... npm run register
//
// Pass DISCORD_GUILD_ID as well to register into a single test server, where
// changes appear instantly instead of taking up to an hour to propagate.

const TOKEN = process.env.DISCORD_TOKEN;
const APP_ID = process.env.DISCORD_APPLICATION_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID;

if (!TOKEN || !APP_ID) {
  console.error('Set DISCORD_TOKEN and DISCORD_APPLICATION_ID first.');
  process.exit(1);
}

const MANAGE_GUILD = String(1 << 5);
const SUB_COMMAND = 1;
const STRING = 3;
const USER = 6;
const CHANNEL = 7;
const ROLE = 8;

const commands = [
  {
    name: 'verify',
    description: 'Verify your school email address and get access',
    dm_permission: false,
  },
  {
    name: 'setup',
    description: 'Set the verified role and post the verification panel',
    dm_permission: false,
    default_member_permissions: MANAGE_GUILD,
    options: [
      { type: ROLE, name: 'role', description: 'Role to grant on success', required: true },
      {
        type: CHANNEL,
        name: 'channel',
        description: 'Where to post the panel (defaults to here)',
        required: false,
        channel_types: [0, 5],
      },
    ],
  },
  {
    name: 'domain',
    description: 'Manage which email domains may verify',
    dm_permission: false,
    default_member_permissions: MANAGE_GUILD,
    options: [
      {
        type: SUB_COMMAND,
        name: 'add',
        description: 'Allow a domain, e.g. pitt.edu, ccac.edu or *.edu',
        options: [
          { type: STRING, name: 'domain', description: 'Domain or *.suffix', required: true },
          {
            type: ROLE,
            name: 'role',
            description: 'Grant this role instead of the default one',
            required: false,
          },
        ],
      },
      {
        type: SUB_COMMAND,
        name: 'remove',
        description: 'Stop allowing a domain',
        options: [
          { type: STRING, name: 'domain', description: 'Domain to remove', required: true },
        ],
      },
      { type: SUB_COMMAND, name: 'list', description: 'Show the allowed domains' },
    ],
  },
  {
    name: 'unverify',
    description: "Clear a member's verification so they can verify again",
    dm_permission: false,
    default_member_permissions: MANAGE_GUILD,
    options: [
      { type: USER, name: 'user', description: 'Member to clear', required: true },
    ],
  },
];

const url = GUILD_ID
  ? `https://discord.com/api/v10/applications/${APP_ID}/guilds/${GUILD_ID}/commands`
  : `https://discord.com/api/v10/applications/${APP_ID}/commands`;

const response = await fetch(url, {
  method: 'PUT',
  headers: {
    authorization: `Bot ${TOKEN}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify(commands),
});

if (!response.ok) {
  console.error(`Discord ${response.status}: ${await response.text()}`);
  process.exit(1);
}

const registered = await response.json();
console.log(
  `Registered ${registered.length} commands ${GUILD_ID ? `in guild ${GUILD_ID}` : 'globally'}:`,
  registered.map((command) => `/${command.name}`).join(' '),
);
