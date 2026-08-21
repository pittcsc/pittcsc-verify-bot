# pittcsc-verify-bot

A Discord bot that confirms a member owns an email address at an allowed
domain, then hands them a role. Built for the Pitt CSC server and `@pitt.edu`,
but the domain list is editable from a slash command, so adding CCAC or any
other school later takes one message and no redeploy.

A Cloudflare Worker on the free plan receives interactions and Cloudflare D1
stores state, both comfortably inside their free tiers. Mail goes out through
either Brevo or Amazon SES, chosen with one environment variable.

## How it works

Discord apps can receive interactions either over a gateway WebSocket or over
plain HTTPS, and the two are mutually exclusive. This one uses HTTPS, so there
is no always-on process to host, restart, or pay for.

```
member clicks Verify  ->  modal asks for an address
                      ->  bot checks the allowlist, mails a 6-digit code
member clicks Enter code -> modal asks for the code
                      ->  bot checks the code, assigns the role
```

Two modals rather than one, because Discord cannot open a modal in reply to a
deferred interaction. The Brevo call happens after the reply is already on its
way, so a slow mail API delays the email rather than blowing Discord's
three-second interaction deadline.

Every reply is ephemeral. An address is never visible to anyone but its owner.

## Privacy

Addresses are stored as an HMAC-SHA-256 under a secret pepper, never in plain
text and never in logs. A bare digest would not be enough: a `@pitt.edu` address
is usually a predictable function of someone's name, so a plain SHA-256 table
could be reversed with a student roster and a few minutes of compute. The HMAC
keeps the "has this address already been used?" check working while making a
leaked database useless on its own.

Plus-addressing is stripped before hashing, so `you+alt@pitt.edu` and
`you@pitt.edu` are the same identity and one mailbox cannot mint many accounts.

## Commands

| Command | Who | What |
| --- | --- | --- |
| `/verify` | anyone | Start verification |
| `/setup role:<role> [channel:<channel>]` | Manage Server | Set the role to grant and post the verification panel |
| `/domain add <domain> [role]` | Manage Server | Allow a domain: `pitt.edu`, `ccac.edu`, `*.edu` |
| `/domain remove <domain>` | Manage Server | Stop allowing one |
| `/domain list` | Manage Server | Show the allowlist |
| `/unverify <user>` | Manage Server | Clear someone's record so they can verify again |

`/domain add` takes an optional role, so `pitt.edu` can grant Student while
`ccac.edu` grants something else. Leave it off and everyone gets the role from
`/setup`. The most specific pattern wins, so an exact `pitt.edu` entry beats a
catch-all `*.edu`.

Wildcards are anchored at a label boundary: `*.edu` covers `pitt.edu` and
`mail.pitt.edu` but not `pitt.edu.example.com`.

## Limits

Ten-minute code expiry, five attempts per code, three codes per member per
hour. Expired codes and stale rate-limit rows are swept nightly by a cron
trigger.

## Setup

### 1. The Discord application

1. Create an application at <https://discord.com/developers/applications>.
2. Under **Bot**, create a bot and copy its token.
3. Under **OAuth2 > URL Generator**, pick scopes `bot` and
   `applications.commands`, and permissions **Manage Roles**, **Send Messages**
   and **Embed Links**. Invite the bot with the generated URL.
4. From **General Information**, copy the Application ID and the Public Key.

### 2. Cloudflare

```bash
npm install
npx wrangler login
npx wrangler d1 create pittcsc-verify
```

Put the returned `database_id` into `wrangler.toml`, along with the application
ID and public key from step 1, then create the tables:

```bash
npm run migrate:remote
```

### 3. Secrets

```bash
npx wrangler secret put DISCORD_TOKEN
npx wrangler secret put EMAIL_HASH_PEPPER   # openssl rand -hex 32
```

Keep `EMAIL_HASH_PEPPER` safe and never rotate it casually. Changing it
invalidates every stored hash, and everyone has to verify again.

Then the mail provider, per the next section.

### 3a. Mail

`MAIL_PROVIDER` in `wrangler.toml` selects the transport. `MAIL_SENDER_EMAIL`,
`MAIL_SENDER_NAME` and `MAIL_REPLY_TO` apply to both.

**Brevo** (default):

```bash
npx wrangler secret put BREVO_API_KEY
```

Generate a **new** API key for this bot rather than reusing the website's, so it
can be revoked on its own. Add the sender address under Brevo's senders;
`steelhacks.org` is already authenticated there, so the address needs no mailbox
of its own.

**Amazon SES**: set `MAIL_PROVIDER = "ses"` and `AWS_REGION`, then:

```bash
npx wrangler secret put AWS_ACCESS_KEY_ID
npx wrangler secret put AWS_SECRET_ACCESS_KEY
```

Use an IAM user whose policy allows nothing but `ses:SendEmail` on the one
sending identity. Three things to know before switching:

- **The sandbox will block this bot entirely.** New SES accounts, per region,
  can only send to *verified* addresses, capped at 200 messages per 24 hours.
  A verification bot exists to mail addresses it has never seen, so it cannot
  work until you request production access from the SES console. AWS responds
  within about 24 hours.
- **Verify the sending domain and set up DKIM** before requesting production
  access. It is what makes the request go through quickly.
- **Watch bounces.** People typo their address, and a typo'd `@pitt.edu` hard
  bounces. SES puts accounts under review past roughly a 5% bounce rate.

The signing detail is already handled in `src/lib/email.js`: SES lives at
`email.<region>.amazonaws.com` but signs as service `ses`, and getting that
wrong is a signature mismatch on every single send.

### 4. Deploy, then point Discord at it

```bash
npm run deploy
DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... npm run register
```

Deploy **before** setting the endpoint. The moment you paste the Worker URL into
**Interactions Endpoint URL** on the application's General Information page,
Discord sends a signed PING and refuses the URL if the response is wrong.

Commands registered globally can take up to an hour to appear. Set
`DISCORD_GUILD_ID` as well to register into one server instantly while testing.

### 5. In the server

Drag the bot's role **above** the verified role in Server Settings > Roles.
Discord will not let a bot assign a role that outranks its own, and this is the
single most common reason verification fails at the last step.

Then:

```
/domain add domain:pitt.edu
/setup role:@Verified channel:#verify
```

## Development

```bash
npm test          # unit tests, no network
npm run dev       # local Worker against local D1
npm run check     # drive the running Worker end to end
```

`npm run check` is the interesting one. It stands up a mock that plays Brevo,
SES and the Discord REST API, then pushes real Ed25519-signed interactions
through the Worker: signature handling, the admin commands, a full
verify-and-get-a-role round trip, and every rejection path. On first run it
writes a throwaway keypair and a `.dev.vars`, and asks you to restart the dev
server.

It exercises whichever provider `MAIL_PROVIDER` names, so flip it in `.dev.vars`
and restart to check the other one. Under SES it also asserts the SigV4
credential scope, which is the part that is easy to get silently wrong. No mail
leaves the machine either way.

Local D1 needs its tables too:

```bash
npm run migrate:local
```

## Layout

```
src/index.js        Worker entrypoint: signature check, error boundary, cron
src/router.js       Dispatch by interaction type and custom_id
src/db.js           Every D1 query
src/commands/       /setup, /domain, /unverify
src/flow/           The two verification steps
src/lib/            Discord REST, mail transports, hashing, domain matching
```

## Prior art

The idea and the interaction shape come from
[EmailVerify](https://github.com/lkaesberg/EmailVerify) by Lars Kaesberg, which
is worth using directly if you would rather not run your own. This is an
independent implementation for a different runtime, not a fork.
