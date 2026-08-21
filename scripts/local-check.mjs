#!/usr/bin/env node
// Drives the real Worker against real local D1, standing in for both Discord
// and Brevo. Covers the one thing unit tests cannot: that Discord's Ed25519
// signature check passes, which is what gates the endpoint being accepted at
// all.
//
//   npm run dev          # in one terminal
//   npm run check        # in another
//
// The first run writes a throwaway keypair and .dev.vars, then asks you to
// restart the dev server so it picks them up.

import { webcrypto as wc } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const WORKER = process.env.WORKER_URL ?? 'http://127.0.0.1:8787';
const MOCK_PORT = 8788;
const KEY_PATH = '.wrangler/local-check-key.json';
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

if (!existsSync(KEY_PATH)) {
  const pair = await wc.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKey = hex(await wc.subtle.exportKey('raw', pair.publicKey));
  mkdirSync('.wrangler', { recursive: true });
  writeFileSync(KEY_PATH, JSON.stringify({
    publicKey,
    jwk: await wc.subtle.exportKey('jwk', pair.privateKey),
  }));
  writeFileSync('.dev.vars', [
    '# Written by scripts/local-check.mjs. Local only -- never commit this.',
    'DISCORD_TOKEN=fake-token-for-local-dev',
    'EMAIL_HASH_PEPPER=local-dev-pepper-not-a-secret',
    `DISCORD_PUBLIC_KEY=${publicKey}`,
    `DISCORD_API_BASE=http://127.0.0.1:${MOCK_PORT}`,
    '',
    '# Flip MAIL_PROVIDER to ses to exercise the other transport; both point at',
    '# the mock, so no mail leaves the machine either way.',
    'MAIL_PROVIDER=brevo',
    'BREVO_API_KEY=fake-brevo-key',
    `BREVO_SEND_URL=http://127.0.0.1:${MOCK_PORT}/v3/smtp/email`,
    'AWS_ACCESS_KEY_ID=AKIAFAKEFAKEFAKEFAKE',
    'AWS_SECRET_ACCESS_KEY=fake-secret-key-for-local-signing-only',
    `SES_ENDPOINT=http://127.0.0.1:${MOCK_PORT}`,
    '',
  ].join('\n'));
  console.log('Wrote a throwaway keypair and .dev.vars.');
  console.log('Restart `npm run dev`, then run `npm run check` again.');
  process.exit(0);
}

// Read the configured sender rather than hardcoding one, so changing the
// sending domain does not break this check.
const config = readFileSync('wrangler.toml', 'utf8');
const devVars = existsSync('.dev.vars') ? readFileSync('.dev.vars', 'utf8') : '';
const setting = (key) =>
  devVars.match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1].trim()
  ?? config.match(new RegExp(`^${key}\\s*=\\s*"(.+)"$`, 'm'))?.[1];
const EXPECTED_SENDER = setting('MAIL_SENDER_EMAIL');
const EXPECTED_REPLY_TO = setting('MAIL_REPLY_TO');

const saved = JSON.parse(readFileSync(KEY_PATH, 'utf8'));
const privateKey = await wc.subtle.importKey('jwk', saved.jwk, { name: 'Ed25519' }, false, ['sign']);

// A stand-in for Brevo (captures the emailed code) and the Discord REST API
// (records role grants and panel posts).
const mail = [];
const discordCalls = [];
const mock = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const codeOf = (html) => html.match(/letter-spacing:8px[^>]*>(\d{6})</)?.[1];

    if (req.url.includes('/smtp/email')) {
      const payload = JSON.parse(body);
      mail.push({
        provider: 'brevo',
        to: payload.to[0].email,
        sender: payload.sender.email,
        replyTo: payload.replyTo.email,
        code: codeOf(payload.htmlContent),
      });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end('{"messageId":"mock"}');
      return;
    }

    if (req.url.includes('/v2/email/outbound-emails')) {
      const payload = JSON.parse(body);
      mail.push({
        provider: 'ses',
        to: payload.Destination.ToAddresses[0],
        sender: payload.FromEmailAddress.match(/<(.+)>/)?.[1] ?? payload.FromEmailAddress,
        replyTo: payload.ReplyToAddresses[0],
        code: codeOf(payload.Content.Simple.Body.Html.Data),
        authorization: req.headers.authorization ?? '',
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"MessageId":"mock"}');
      return;
    }
    discordCalls.push({ method: req.method, path: req.url });
    res.writeHead(204);
    res.end();
  });
});
await new Promise((resolve) => mock.listen(MOCK_PORT, resolve));

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail.replace(/\n/g, ' ')}` : ''}`);
};

async function post(body, { corrupt = false, omitHeaders = false } = {}) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  let signature = hex(await wc.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(timestamp + body)));
  if (corrupt) signature = (signature[0] === 'a' ? 'b' : 'a') + signature.slice(1);
  const response = await fetch(WORKER, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(omitHeaders ? {} : { 'x-signature-ed25519': signature, 'x-signature-timestamp': timestamp }),
    },
    body,
  });
  return { status: response.status, text: await response.text() };
}

const send = async (payload) => JSON.parse((await post(JSON.stringify(payload))).text);
const text = (response) => response.data?.content ?? `<response type ${response.type}>`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

try {
  await fetch(WORKER);
} catch {
  console.error(`Nothing is listening on ${WORKER}. Start it with \`npm run dev\` first.`);
  mock.close();
  process.exit(1);
}

console.log('\n--- signature handling ---');
const ping = await post(JSON.stringify({ type: 1 }));
check('signed PING gets a PONG', ping.status === 200 && ping.text === '{"type":1}', ping.text);
check('tampered signature is rejected', (await post('{"type":1}', { corrupt: true })).status === 401);
check('missing headers are rejected', (await post('{"type":1}', { omitHeaders: true })).status === 401);
check('GET is a health check', (await fetch(WORKER)).status === 200);

// A fresh guild per run keeps the checks idempotent.
const GUILD = `local-check-${Date.now()}`;
const ADMIN = String(1n << 5n);
const base = { guild_id: GUILD, channel_id: 'chan-1', guild: { name: 'Pitt CSC' } };
const cmd = (name, options, userId = 'admin', permissions = ADMIN) =>
  ({ ...base, type: 2, member: { user: { id: userId }, permissions }, data: { name, options } });
const button = (customId, userId) =>
  ({ ...base, type: 3, member: { user: { id: userId }, permissions: '0' }, data: { custom_id: customId } });
const submit = (customId, inputId, value, userId) => ({
  ...base,
  type: 5,
  member: { user: { id: userId }, permissions: '0' },
  data: { custom_id: customId, components: [{ components: [{ custom_id: inputId, value }] }] },
});

console.log('\n--- admin setup ---');
let r = await send(cmd('domain', [{ name: 'add', options: [{ name: 'domain', value: '@Pitt.EDU' }] }]));
check('/domain add normalizes what was typed', text(r).includes('`@pitt.edu`'), text(r));
r = await send(cmd('domain', [{ name: 'add', options: [
  { name: 'domain', value: 'ccac.edu' }, { name: 'role', value: 'role-ccac' }] }]));
check('/domain add takes a per-domain role', text(r).includes('role-ccac'), text(r));
r = await send(cmd('domain', [{ name: 'add', options: [{ name: 'domain', value: 'not a domain' }] }]));
check('/domain add rejects junk', text(r).includes('not a usable domain'), text(r));
r = await send(cmd('domain', [{ name: 'list' }], 'rando', '0'));
check('/domain refuses a non-admin', text(r).includes('Manage Server'), text(r));
r = await send(cmd('setup', [{ name: 'role', value: 'role-verified' }]));
check('/setup saves the role', text(r).includes('role-verified'), text(r));
check('/setup posts the panel', discordCalls.some((c) => c.path === '/channels/chan-1/messages'));

console.log('\n--- verification ---');
r = await send(button('verify:start', 'member-1'));
check('the Verify button opens the address modal', r.type === 9 && r.data.custom_id === 'verify:email');
r = await send(submit('verify:email', 'address', ' Shreyash+tag@PITT.edu ', 'member-1'));
check('an allowed address is accepted', text(r).toLowerCase().includes('code sent'), text(r));
check('the reply masks the address', !text(r).includes('shreyash@pitt.edu'), text(r));
await settle();
check('the plus tag is stripped before sending', mail[0]?.to === 'shreyash@pitt.edu', mail[0]?.to);
check('it is sent from the configured address', mail[0]?.sender === EXPECTED_SENDER,
  `${mail[0]?.sender} (expected ${EXPECTED_SENDER})`);
check('replies go to the configured inbox', mail[0]?.replyTo === EXPECTED_REPLY_TO,
  `${mail[0]?.replyTo} (expected ${EXPECTED_REPLY_TO})`);
check('the email carries a six-digit code', /^\d{6}$/.test(mail[0]?.code ?? ''), String(mail[0]?.code));
console.log(`      (mail provider under test: ${mail[0]?.provider})`);
if (mail[0]?.provider === 'ses') {
  // SES signs as `ses` even though the host is email.<region>.amazonaws.com.
  // Getting this wrong is a signature mismatch on every send.
  // Credential=<key>/<date>/<region>/<service>/aws4_request
  const scope = mail[0].authorization.match(
    /Credential=[^/]+\/(\d{8})\/([^/]+)\/([^/]+)\/([^,]+)/);
  check('SES request is SigV4 signed', mail[0].authorization.startsWith('AWS4-HMAC-SHA256'),
    mail[0].authorization.slice(0, 40));
  check('SES is signed with service "ses", not "email"', scope?.[3] === 'ses', String(scope?.[3]));
  check('the credential scope is region-correct', scope?.[2] === 'us-east-1', String(scope?.[2]));
  check('the credential scope terminates correctly', scope?.[4] === 'aws4_request', String(scope?.[4]));
}

r = await send(submit('verify:code', 'code', '000000', 'member-1'));
check('a wrong code is counted', text(r).includes('4 tries left'), text(r));
r = await send(submit('verify:code', 'code', mail[0].code, 'member-1'));
check('the right code verifies', text(r).toLowerCase().includes('verified'), text(r));
check('the role is granted', discordCalls.some(
  (c) => c.method === 'PUT' && c.path === `/guilds/${GUILD}/members/member-1/roles/role-verified`));
r = await send(button('verify:start', 'member-1'));
check('an already-verified member is told so', text(r).includes('already verified'), text(r));

console.log('\n--- rejections ---');
r = await send(submit('verify:email', 'address', 'someone@gmail.com', 'member-2'));
check('an outside domain is turned away', text(r).includes('@gmail.com') && text(r).includes('pitt.edu'), text(r));
r = await send(submit('verify:email', 'address', 'shreyash@pitt.edu', 'member-2'));
check('an address claimed by someone else is refused', text(r).includes('already linked'), text(r));

r = await send(submit('verify:email', 'address', 'someone@ccac.edu', 'member-3'));
await settle();
await send(submit('verify:code', 'code', mail.at(-1).code, 'member-3'));
check('the per-domain role beats the default', discordCalls.some(
  (c) => c.path === `/guilds/${GUILD}/members/member-3/roles/role-ccac`));

await send(submit('verify:email', 'address', 'burner@pitt.edu', 'member-4'));
await settle();
for (let i = 0; i < 4; i += 1) await send(submit('verify:code', 'code', '111111', 'member-4'));
r = await send(submit('verify:code', 'code', '111111', 'member-4'));
check('the fifth wrong guess burns the code', text(r).includes('Too many wrong guesses'), text(r));
r = await send(submit('verify:code', 'code', mail.at(-1).code, 'member-4'));
check('a burned code cannot be redeemed', text(r).includes('no code waiting'), text(r));

for (let i = 0; i < 2; i += 1) await send(submit('verify:email', 'address', 'burner@pitt.edu', 'member-4'));
r = await send(submit('verify:email', 'address', 'burner@pitt.edu', 'member-4'));
check('the hourly send limit trips', text(r).includes('past hour'), text(r));

console.log('\n--- unverify ---');
r = await send(cmd('unverify', [{ name: 'user', value: 'member-1' }]));
check('/unverify clears the record', text(r).includes('free to use again'), text(r));
check('/unverify takes the role back', discordCalls.some(
  (c) => c.method === 'DELETE' && c.path === `/guilds/${GUILD}/members/member-1/roles/role-verified`));
r = await send(submit('verify:email', 'address', 'shreyash@pitt.edu', 'member-2'));
check('the freed address can be claimed again', text(r).toLowerCase().includes('code sent'), text(r));

mock.close();
console.log(failed === 0 ? '\nall local checks passed' : `\n${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
