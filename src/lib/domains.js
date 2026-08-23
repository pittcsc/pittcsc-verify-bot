// Address normalization and allowlist matching. Everything here is pure so it
// can be unit tested without a Worker or a database.

const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
// A mail domain always has at least two labels; a wildcard base may be a bare
// suffix, which is what makes `*.edu` work.
const DOMAIN_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);
const SUFFIX_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);
const LOCAL_RE = /^[a-z0-9!#$%&'*/=?^_`{|}~.+-]+$/;

/**
 * Splits and canonicalizes an address.
 *
 * Lowercases, and drops any `+tag` from the local part so that one mailbox
 * cannot mint an unlimited number of verified identities.
 *
 * @param {string} raw What the user typed.
 * @return {{email: string, local: string, domain: string}|null} Null if the
 *   address is not shaped like an address.
 */
export function normalizeEmail(raw) {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > 254) return null;

  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;

  let local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);

  if (!LOCAL_RE.test(local) || local.length > 64) return null;
  if (!DOMAIN_RE.test(domain)) return null;

  // Reject before stripping, so the empty-local case is decided up front
  // rather than tested against an already-modified value.
  const plus = local.indexOf('+');
  if (plus === 0) return null;
  if (plus > 0) local = local.slice(0, plus);

  return { email: `${local}@${domain}`, local, domain };
}

/**
 * Canonicalizes an allowlist pattern typed into `/domain add`.
 *
 * Accepts `pitt.edu`, `@pitt.edu` and `*.edu`.
 *
 * @param {string} raw The pattern as typed.
 * @return {string|null} The canonical pattern, or null if unusable.
 */
export function normalizePattern(raw) {
  let pattern = String(raw ?? '').trim().toLowerCase();
  if (pattern.startsWith('@')) pattern = pattern.slice(1);
  if (pattern.startsWith('*.')) {
    const base = pattern.slice(2);
    return SUFFIX_RE.test(base) ? `*.${base}` : null;
  }
  return DOMAIN_RE.test(pattern) ? pattern : null;
}

/**
 * Tests one domain against one canonical pattern.
 *
 * Wildcards are anchored at a label boundary: `*.edu` covers `pitt.edu` and
 * `mail.pitt.edu` but never `pitt.edu.example.com`.
 *
 * @param {string} domain The domain half of a normalized address.
 * @param {string} pattern A pattern from `normalizePattern`.
 * @return {boolean} True on a match.
 */
export function matchesPattern(domain, pattern) {
  if (!domain || !pattern) return false;
  if (pattern.startsWith('*.')) {
    const base = pattern.slice(2);
    return domain === base || domain.endsWith(`.${base}`);
  }
  return domain === pattern;
}

/**
 * Picks the allowlist row that should govern a domain.
 *
 * The most specific pattern wins, so a `pitt.edu` row with its own role beats a
 * catch-all `*.edu` row and the granted role is predictable.
 *
 * @param {string} domain The domain half of a normalized address.
 * @param {Array<{pattern: string, role_id: ?string}>} rows Allowlist rows.
 * @return {{pattern: string, role_id: ?string}|null} The winning row.
 */
export function findAllowRule(domain, rows) {
  let best = null;
  let bestScore = -1;
  for (const row of rows ?? []) {
    if (!matchesPattern(domain, row.pattern)) continue;
    // Exact patterns outrank wildcards; among wildcards, the longer base wins.
    const score = row.pattern.startsWith('*.') ? row.pattern.length : 1000 + row.pattern.length;
    if (score > bestScore) {
      best = row;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Obscures an address for display back to its owner.
 *
 * Keeps enough for someone to recognize their own address and not enough for a
 * shoulder surfer to learn a stranger's.
 *
 * Uses a bullet rather than an asterisk: Discord treats `*` as markdown, so a
 * masked address collides with any surrounding emphasis and renders mangled.
 *
 * @param {string} email A normalized address.
 * @return {string} For example `sh\u2022\u2022\u2022n@pitt.edu`.
 */
export function maskEmail(email) {
  const DOT = '\u2022';
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at);
  if (local.length <= 2) return `${local[0]}${DOT.repeat(3)}${domain}`;
  const head = local.slice(0, 2);
  const tail = local.slice(-1);
  return `${head}${DOT.repeat(Math.max(3, local.length - 3))}${tail}${domain}`;
}

/**
 * Renders an allowlist as a short inline list for a member-facing message.
 *
 * Shared so the verification panel and the rejection message cannot drift
 * apart: both are telling a member the same thing.
 *
 * @param {Array<{pattern: string}>} rows The guild's allowlist.
 * @return {string} A comma-separated list, or a neutral phrase when empty.
 */
export function describeDomains(rows) {
  if (!rows?.length) return 'none configured yet';
  return rows.map((row) => `\`@${row.pattern}\``).join(', ');
}
