#!/usr/bin/env node
// Checks whether SES is actually ready to carry verification mail, and can
// send one real message to prove it.
//
//   npm run ses:preflight                 # report status only
//   npm run ses:preflight -- --send you@pitt.edu
//
// The send path goes through src/lib/email.js, so a pass here exercises the
// same signing and request shape the Worker uses in production.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AwsClient } from 'aws4fetch';
import { sendVerificationCode } from '../src/lib/email.js';

const args = process.argv.slice(2);
const sendTo = args[args.indexOf('--send') + 1];
if (args.includes('--send') && !sendTo) {
  console.error('--send needs an address.');
  process.exit(1);
}

/**
 * Loads credentials from the environment, falling back to ~/.aws/credentials.
 *
 * @param {string} profile The profile name to read.
 * @return {{accessKeyId: string, secretAccessKey: string, sessionToken: ?string}} Credentials.
 */
function loadCredentials(profile = process.env.AWS_PROFILE || 'default') {
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      sessionToken: process.env.AWS_SESSION_TOKEN ?? null,
    };
  }
  let ini;
  try {
    ini = readFileSync(join(homedir(), '.aws', 'credentials'), 'utf8');
  } catch {
    console.error('No AWS credentials in the environment or ~/.aws/credentials.');
    process.exit(1);
  }
  const section = ini.split(/^\[/m).find((block) => block.startsWith(`${profile}]`));
  if (!section) {
    console.error(`No [${profile}] profile in ~/.aws/credentials.`);
    process.exit(1);
  }
  const read = (key) => section.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, 'm'))?.[1].trim();
  return {
    accessKeyId: read('aws_access_key_id'),
    secretAccessKey: read('aws_secret_access_key'),
    sessionToken: read('aws_session_token') ?? null,
  };
}

const region = process.env.AWS_REGION || 'us-east-1';
const credentials = loadCredentials();
// Pinned to `ses`: the host is email.<region>.amazonaws.com but the signing
// name is not. See the note in src/lib/email.js.
const client = new AwsClient({ ...credentials, service: 'ses', region });
const endpoint = `https://email.${region}.amazonaws.com`;

/**
 * Calls the SES v2 API and parses the result.
 *
 * @param {string} path An API path.
 * @return {Promise<object>} The parsed body.
 */
async function ses(path) {
  const response = await client.fetch(`${endpoint}${path}`);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`SES ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

console.log(`region: ${region}\n`);

const account = await ses('/v2/email/account');
const production = account.ProductionAccessEnabled === true;
console.log(`sending enabled:   ${account.SendingEnabled}`);
console.log(`production access: ${production ? 'yes' : 'NO -- still in the sandbox'}`);
console.log(`daily quota:       ${account.SendQuota?.Max24HourSend} (${account.SendQuota?.SentLast24Hours} used)`);

const { EmailIdentities: identities = [] } = await ses('/v2/email/identities');
console.log(`\nidentities: ${identities.length === 0 ? 'none' : ''}`);
for (const identity of identities) {
  const detail = await ses(`/v2/email/identities/${encodeURIComponent(identity.IdentityName)}`);
  const dkim = detail.DkimAttributes ?? {};
  console.log(`  ${identity.IdentityName} (${identity.IdentityType})`);
  console.log(`    verified: ${identity.SendingEnabled ? 'yes' : 'no'}   DKIM: ${dkim.Status ?? 'unknown'}`);
  for (const token of dkim.Tokens ?? []) {
    console.log(`    CNAME  ${token}._domainkey.${identity.IdentityName}  ->  ${token}.dkim.amazonses.com`);
  }
}

if (!production) {
  console.log(
    '\nWhile the account is in the sandbox SES will only deliver to addresses you\n' +
    'have verified, capped at 200 a day. The bot mails addresses it has never\n' +
    'seen, so it cannot work until you request production access from the SES\n' +
    'console. Verify the sending domain first -- it makes approval faster.',
  );
}

if (!sendTo) {
  console.log('\nPass --send <address> to put a real message through the Worker\'s own send path.');
  process.exit(0);
}

console.log(`\nsending a test message to ${sendTo} ...`);
await sendVerificationCode({
  MAIL_PROVIDER: 'ses',
  MAIL_SENDER_EMAIL: process.env.MAIL_SENDER_EMAIL,
  MAIL_SENDER_NAME: process.env.MAIL_SENDER_NAME || 'Pitt CSC',
  MAIL_REPLY_TO: process.env.MAIL_REPLY_TO || process.env.MAIL_SENDER_EMAIL,
  AWS_REGION: region,
  AWS_ACCESS_KEY_ID: credentials.accessKeyId,
  AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
  ...(credentials.sessionToken ? { AWS_SESSION_TOKEN: credentials.sessionToken } : {}),
}, {
  to: sendTo,
  code: '000000',
  guildName: 'Pitt CSC (preflight)',
  expiryMinutes: 10,
});
console.log('SES accepted it. Check the inbox, and the spam folder.');
