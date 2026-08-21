// Worker entrypoint. Discord posts every interaction here over plain HTTPS --
// there is no gateway connection and no long-lived process.

import { verifyKey } from 'discord-interactions';
import { purgeExpired } from './db.js';
import { ephemeral } from './lib/discord.js';
import { route } from './router.js';

/**
 * Confirms a request really came from Discord.
 *
 * Discord signs every interaction and periodically sends deliberately bad
 * signatures to check. A single missed rejection gets the endpoint disabled.
 *
 * @param {Request} request The incoming request.
 * @param {object} env The Worker environment.
 * @return {Promise<string|null>} The raw body when valid, otherwise null.
 */
async function readVerifiedBody(request, env) {
  const signature = request.headers.get('x-signature-ed25519');
  const timestamp = request.headers.get('x-signature-timestamp');
  if (!signature || !timestamp) return null;

  const body = await request.text();
  const valid = await verifyKey(body, signature, timestamp, env.DISCORD_PUBLIC_KEY);
  return valid ? body : null;
}

export default {
  /**
   * Handles an inbound HTTP request.
   *
   * @param {Request} request The incoming request.
   * @param {object} env The Worker environment.
   * @param {object} ctx The execution context.
   * @return {Promise<Response>} The response.
   */
  async fetch(request, env, ctx) {
    if (request.method === 'GET') {
      return new Response('pittcsc-verify-bot is up.', {
        headers: { 'content-type': 'text/plain' },
      });
    }
    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 });
    }

    const body = await readVerifiedBody(request, env);
    if (body === null) {
      return new Response('Bad request signature', { status: 401 });
    }

    let interaction;
    try {
      interaction = JSON.parse(body);
    } catch {
      return new Response('Malformed payload', { status: 400 });
    }

    try {
      return await route(interaction, env, ctx);
    } catch (error) {
      // A thrown handler would otherwise leave the member staring at
      // "application did not respond" with nothing in the logs.
      console.error(`interaction ${interaction.type} failed: ${error.stack ?? error.message}`);
      return ephemeral('Something broke on my end. Try again in a minute.');
    }
  },

  /**
   * Nightly cleanup of expired codes and stale rate-limit rows.
   *
   * @param {object} event The scheduled event.
   * @param {object} env The Worker environment.
   * @param {object} ctx The execution context.
   * @return {Promise<void>} Resolves when cleanup finishes.
   */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(purgeExpired(env.DB, Date.now()));
  },
};
