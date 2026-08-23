# pittcsc-verify-bot

Discord bot for the Pitt CSC server. It checks that a member owns an
`@pitt.edu` address before giving them a role.

Runs as a Cloudflare Worker with a D1 database, and sends mail through Amazon
SES. Nothing here costs anything at our volume.

## How verification works

A member clicks **Verify** on a panel in `#verify`, types their address into a
popup, and gets a six digit code by email. They click **Enter code**, type it
in, and the bot assigns the Verified role. Every reply is ephemeral, so nobody
else in the channel sees their address.

There are two popups instead of one because Discord will not open a modal in
response to a deferred interaction. The email is sent after the reply has
already gone out, which keeps a slow mail API from blowing Discord's three
second deadline.

The bot receives interactions over HTTPS rather than a gateway connection.
That is why there is no server to keep running, and also why it cannot DM
people when they join. The panel in `#verify` is the entry point.

## What gets stored

Email addresses are never stored in plaintext, only as an HMAC-SHA-256 digest
under a secret pepper. A plain hash would not be good enough here: Pitt
addresses are mostly initials and a number, so a plain SHA-256 table could be
worked out from a student roster in an afternoon. The HMAC still lets us check
whether an address has already been claimed.

Plus addressing is stripped before hashing, so `abc123+alt@pitt.edu` and
`abc123@pitt.edu` count as the same person.

## Commands

| Command | Who | What it does |
| --- | --- | --- |
| `/verify` | anyone | Starts verification |
| `/setup role:<role> [channel:<channel>]` | Manage Server | Sets the role to grant and posts the panel |
| `/domain add <domain> [role]` | Manage Server | Allows a domain |
| `/domain remove <domain>` | Manage Server | Stops allowing one |
| `/domain list` | Manage Server | Shows the allowlist |
| `/unverify <user>` | Manage Server | Clears someone's record so they can verify again |

Domains can be exact (`pitt.edu`) or wildcards (`*.edu`). Wildcards only match
at a label boundary, so `*.edu` covers `mail.pitt.edu` but not
`pitt.edu.example.com`. The most specific match wins.

`/domain add` takes an optional role, so different schools can get different
roles. Without one, everybody gets the role from `/setup`.

Codes expire after ten minutes. Five wrong guesses burns the code, and members
are limited to three codes an hour. A nightly cron clears out expired rows.

## Running your own

### Discord

Create an application at <https://discord.com/developers/applications>, add a
bot user, and copy the token. Invite it with scopes `bot` and
`applications.commands`, and permissions Manage Roles, Send Messages, and Embed
Links. Copy the Application ID and Public Key from General Information into
`wrangler.toml`.

### Cloudflare

```bash
npm install
npx wrangler login
npx wrangler d1 create pittcsc-verify
```

Put the returned `database_id` in `wrangler.toml`, then:

```bash
npm run migrate:remote
npx wrangler secret put DISCORD_TOKEN
npx wrangler secret put EMAIL_HASH_PEPPER   # openssl rand -hex 32
```

Save the pepper somewhere durable before you set it. Cloudflare secrets are
write only, and if you lose that value every stored hash becomes meaningless
and everyone has to verify again.

### Amazon SES

Order matters here. SES caches a failed verification check and then backs off
for hours, so if you create the identity before the DNS exists you will be
waiting a long time for no reason.

1. Add the DNS records first where you can, or be ready to add them within a
   minute of creating the identity.
2. Create a domain identity for your sending domain with Easy DKIM, and
   publish the three CNAMEs it gives you.
3. Set a custom MAIL FROM subdomain (we use `mail.pittcsc.org`) and publish its
   MX and SPF records. Without this the Return-Path sits on `amazonses.com`,
   SPF does not align with the From domain, and Microsoft tenants are much more
   likely to quarantine you.
4. Publish a DMARC record. `p=none` is enough.
5. Request production access. New accounts are sandboxed to 200 messages a day
   and can only send to addresses they have already verified, which a
   verification bot obviously cannot work with. Approval took us two rounds of
   correspondence.

Then create an IAM user for the bot with nothing but `ses:SendEmail`:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "ses:SendEmail",
    "Resource": "arn:aws:ses:us-east-1:<account-id>:identity/*"
  }]
}
```

The wildcard is deliberate. While the account is sandboxed SES checks
permission against the recipient identity as well as the sender, so scoping to
just the sending domain fails with a confusing authorization error.

```bash
npx wrangler secret put AWS_ACCESS_KEY_ID
npx wrangler secret put AWS_SECRET_ACCESS_KEY
```

Set those with one command at a time. Pasting a multi line block into a
terminal while `wrangler secret put` is waiting on stdin will feed it the wrong
line, and you end up with a shell command stored as your access key.

Check where things stand at any point:

```bash
AWS_PROFILE=yourprofile npm run ses:preflight
```

It reports sandbox status, verified identities, and their DKIM records. Add
`-- --send you@pitt.edu` to push a real message through the same code path the
Worker uses.

### Deploy

```bash
npm run deploy
DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... npm run register
```

Deploy before pasting the Worker URL into **Interactions Endpoint URL** in the
Discord portal. Discord sends a signed ping the instant you save and rejects
the URL if nothing answers correctly.

Global commands take up to an hour to show up. Set `DISCORD_GUILD_ID` as well
to register them into one server immediately.

### In the server

Drag the bot's role above the Verified role in Server Settings, or it cannot
assign it. Discord does not let a bot grant a role that outranks its own, and
this is the most common reason verification fails at the last step.

Set `@everyone` so `#verify` is the only visible channel, then:

```
/domain add domain:pitt.edu
/setup role:@Verified channel:#verify
```

## Development

```bash
npm test          # unit tests, no network
npm run dev       # local Worker against local D1
npm run check     # drives the running Worker end to end
npm run migrate:local
```

`npm run check` stands up a mock that impersonates SES, Brevo, and the Discord
REST API, then sends real Ed25519 signed interactions at the Worker. It covers
signature handling, the admin commands, a full verify and role grant, and the
rejection paths. First run writes a throwaway keypair and a `.dev.vars` and
asks you to restart the dev server. No mail leaves your machine.

`MAIL_PROVIDER` picks between `ses` and `brevo`. Brevo is kept around as a
fallback in case SES ever needs replacing in a hurry.

## Layout

```
src/index.js        entrypoint: signature check, error boundary, cron
src/router.js       dispatch by interaction type and custom_id
src/db.js           every D1 query
src/commands/       /setup, /domain, /unverify
src/flow/           the two verification steps
src/lib/            Discord REST, mail, hashing, domain matching
```

## Credits

The interaction design follows [EmailVerify](https://github.com/lkaesberg/EmailVerify)
by Lars Kaesberg, which is a good bot and worth using if you would rather not
run your own. This is a separate implementation for a different runtime, not a
fork of it.
