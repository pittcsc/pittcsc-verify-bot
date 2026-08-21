// Every D1 query lives here so the flow and command modules stay readable and
// the schema has a single point of contact.

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_TTL_MINUTES = CODE_TTL_MS / 60000;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_SENDS_PER_HOUR = 3;
const SEND_WINDOW_MS = 60 * 60 * 1000;

/**
 * Reads a guild's configuration row.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @return {Promise<object|null>} The row, or null when unconfigured.
 */
export function getGuildConfig(db, guildId) {
  return db.prepare('SELECT * FROM guild_config WHERE guild_id = ?').bind(guildId).first();
}

/**
 * Stores the role handed out on successful verification.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} roleId The verified role.
 * @return {Promise<void>} Resolves once written.
 */
export async function setVerifiedRole(db, guildId, roleId) {
  await db.prepare(`
    INSERT INTO guild_config (guild_id, verified_role_id) VALUES (?, ?)
    ON CONFLICT (guild_id) DO UPDATE SET verified_role_id = excluded.verified_role_id
  `).bind(guildId, roleId).run();
}

/**
 * Lists a guild's allowed domain patterns.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @return {Promise<Array<{pattern: string, role_id: ?string}>>} The allowlist.
 */
export async function listDomains(db, guildId) {
  const { results } = await db
    .prepare('SELECT pattern, role_id FROM allowed_domains WHERE guild_id = ? ORDER BY pattern')
    .bind(guildId)
    .all();
  return results ?? [];
}

/**
 * Adds or updates an allowlist pattern.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} pattern A canonical pattern.
 * @param {?string} roleId An optional role for this pattern.
 * @return {Promise<void>} Resolves once written.
 */
export async function addDomain(db, guildId, pattern, roleId) {
  await db.prepare(`
    INSERT INTO allowed_domains (guild_id, pattern, role_id) VALUES (?, ?, ?)
    ON CONFLICT (guild_id, pattern) DO UPDATE SET role_id = excluded.role_id
  `).bind(guildId, pattern, roleId ?? null).run();
}

/**
 * Removes an allowlist pattern.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} pattern A canonical pattern.
 * @return {Promise<boolean>} True when a row was actually removed.
 */
export async function removeDomain(db, guildId, pattern) {
  const result = await db
    .prepare('DELETE FROM allowed_domains WHERE guild_id = ? AND pattern = ?')
    .bind(guildId, pattern)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * Finds who, if anyone, has already verified with an address.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} emailHash The address hash.
 * @return {Promise<object|null>} The owning row, or null.
 */
export function findByEmailHash(db, guildId, emailHash) {
  return db
    .prepare('SELECT user_id FROM verified_members WHERE guild_id = ? AND email_hash = ?')
    .bind(guildId, emailHash)
    .first();
}

/**
 * Counts how many codes a member has requested in the last hour.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @param {number} now The current epoch milliseconds.
 * @return {Promise<number>} The number of recent sends.
 */
export async function countRecentSends(db, guildId, userId, now) {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM send_log WHERE guild_id = ? AND user_id = ? AND sent_at > ?')
    .bind(guildId, userId, now - SEND_WINDOW_MS)
    .first();
  return row?.n ?? 0;
}

/**
 * Records a pending verification and its rate-limit entry.
 *
 * One pending row per member: requesting a new code replaces the old one.
 *
 * @param {object} db The D1 binding.
 * @param {object} pending The pending verification.
 * @param {string} pending.guildId The guild.
 * @param {string} pending.userId The member.
 * @param {string} pending.emailHash The address hash.
 * @param {string} pending.masked The masked address for display.
 * @param {string} pending.domain The address domain.
 * @param {string} pending.codeHash The code hash.
 * @param {number} pending.expiresAt Expiry in epoch milliseconds.
 * @param {number} pending.now The current epoch milliseconds.
 * @return {Promise<void>} Resolves once written.
 */
export async function savePending(db, pending) {
  await db.batch([
    db.prepare(`
      INSERT INTO pending_verifications
        (guild_id, user_id, email_hash, masked, domain, code_hash, expires_at, attempts)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT (guild_id, user_id) DO UPDATE SET
        email_hash = excluded.email_hash,
        masked     = excluded.masked,
        domain     = excluded.domain,
        code_hash  = excluded.code_hash,
        expires_at = excluded.expires_at,
        attempts   = 0
    `).bind(
      pending.guildId,
      pending.userId,
      pending.emailHash,
      pending.masked,
      pending.domain,
      pending.codeHash,
      pending.expiresAt,
    ),
    db.prepare('INSERT INTO send_log (guild_id, user_id, sent_at) VALUES (?, ?, ?)')
      .bind(pending.guildId, pending.userId, pending.now),
  ]);
}

/**
 * Reads a member's pending verification.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @return {Promise<object|null>} The pending row, or null.
 */
export function getPending(db, guildId, userId) {
  return db
    .prepare('SELECT * FROM pending_verifications WHERE guild_id = ? AND user_id = ?')
    .bind(guildId, userId)
    .first();
}

/**
 * Records one wrong guess.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @return {Promise<void>} Resolves once written.
 */
export async function bumpAttempts(db, guildId, userId) {
  await db
    .prepare('UPDATE pending_verifications SET attempts = attempts + 1 WHERE guild_id = ? AND user_id = ?')
    .bind(guildId, userId)
    .run();
}

/**
 * Discards a pending verification.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @return {Promise<void>} Resolves once written.
 */
export async function clearPending(db, guildId, userId) {
  await db
    .prepare('DELETE FROM pending_verifications WHERE guild_id = ? AND user_id = ?')
    .bind(guildId, userId)
    .run();
}

/**
 * Marks a member verified and clears their pending row.
 *
 * Any earlier verification for the same member is dropped first, so someone
 * whose address changed can re-verify without an admin stepping in.
 *
 * @param {object} db The D1 binding.
 * @param {object} record The verification record.
 * @param {string} record.guildId The guild.
 * @param {string} record.userId The member.
 * @param {string} record.emailHash The address hash.
 * @param {string} record.domain The address domain.
 * @param {?string} record.roleId The role granted.
 * @param {number} record.now The current epoch milliseconds.
 * @return {Promise<void>} Resolves once written.
 */
export async function markVerified(db, record) {
  await db.batch([
    db.prepare('DELETE FROM verified_members WHERE guild_id = ? AND user_id = ?')
      .bind(record.guildId, record.userId),
    db.prepare(`
      INSERT INTO verified_members
        (guild_id, email_hash, user_id, domain, granted_role_id, verified_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (guild_id, email_hash) DO UPDATE SET
        user_id         = excluded.user_id,
        domain          = excluded.domain,
        granted_role_id = excluded.granted_role_id,
        verified_at     = excluded.verified_at
    `).bind(
      record.guildId,
      record.emailHash,
      record.userId,
      record.domain,
      record.roleId ?? null,
      record.now,
    ),
    db.prepare('DELETE FROM pending_verifications WHERE guild_id = ? AND user_id = ?')
      .bind(record.guildId, record.userId),
  ]);
}

/**
 * Reads a member's verification record.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @return {Promise<object|null>} The record, or null.
 */
export function getVerification(db, guildId, userId) {
  return db
    .prepare('SELECT * FROM verified_members WHERE guild_id = ? AND user_id = ?')
    .bind(guildId, userId)
    .first();
}

/**
 * Erases everything the bot knows about a member.
 *
 * @param {object} db The D1 binding.
 * @param {string} guildId The guild.
 * @param {string} userId The member.
 * @return {Promise<void>} Resolves once written.
 */
export async function forgetMember(db, guildId, userId) {
  await db.batch([
    db.prepare('DELETE FROM verified_members WHERE guild_id = ? AND user_id = ?').bind(guildId, userId),
    db.prepare('DELETE FROM pending_verifications WHERE guild_id = ? AND user_id = ?').bind(guildId, userId),
    db.prepare('DELETE FROM send_log WHERE guild_id = ? AND user_id = ?').bind(guildId, userId),
  ]);
}

/**
 * Drops expired codes and stale rate-limit rows.
 *
 * @param {object} db The D1 binding.
 * @param {number} now The current epoch milliseconds.
 * @return {Promise<void>} Resolves once written.
 */
export async function purgeExpired(db, now) {
  await db.batch([
    db.prepare('DELETE FROM pending_verifications WHERE expires_at < ?').bind(now),
    db.prepare('DELETE FROM send_log WHERE sent_at < ?').bind(now - 24 * 60 * 60 * 1000),
  ]);
}
