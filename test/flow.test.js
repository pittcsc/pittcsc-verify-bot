import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db.js', async (importOriginal) => ({
  ...(await importOriginal()),
  bumpAttempts: vi.fn(),
  clearPending: vi.fn(),
  countRecentSends: vi.fn(),
  findByEmailHash: vi.fn(),
  getGuildConfig: vi.fn(),
  getPending: vi.fn(),
  listDomains: vi.fn(),
  markVerified: vi.fn(),
  savePending: vi.fn(),
}));

vi.mock('../src/lib/discord.js', async (importOriginal) => ({
  ...(await importOriginal()),
  addRole: vi.fn(),
}));

vi.mock('../src/lib/email.js', () => ({ sendVerificationCode: vi.fn().mockResolvedValue(undefined) }));

const db = await import('../src/db.js');
const discord = await import('../src/lib/discord.js');
const email = await import('../src/lib/email.js');
const { handleEmailSubmit } = await import('../src/flow/requestCode.js');
const { handleCodeSubmit } = await import('../src/flow/submitCode.js');
const { hashCode, hashEmail } = await import('../src/lib/hash.js');

const PEPPER = 'test-pepper';
const env = { DB: {}, EMAIL_HASH_PEPPER: PEPPER };
const ctx = { waitUntil: (promise) => promise };

const interaction = {
  guild_id: 'g1',
  guild: { name: 'Pitt CSC' },
  member: { user: { id: 'u1' } },
};

/**
 * Reads the content string out of an interaction response.
 *
 * @param {Response} response The response from a handler.
 * @return {Promise<string>} The message content.
 */
async function contentOf(response) {
  return (await response.json()).data.content;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.listDomains.mockResolvedValue([{ pattern: 'pitt.edu', role_id: null }]);
  db.findByEmailHash.mockResolvedValue(null);
  db.countRecentSends.mockResolvedValue(0);
  db.savePending.mockResolvedValue(undefined);
  db.getGuildConfig.mockResolvedValue({ verified_role_id: 'role-verified' });
});

describe('handleEmailSubmit', () => {
  it('sends a code for an allowed domain and never echoes the address', async () => {
    const response = await handleEmailSubmit(interaction, env, ctx, 'Shreyash@PITT.edu');
    const content = await contentOf(response);

    expect(email.sendVerificationCode).toHaveBeenCalledOnce();
    expect(email.sendVerificationCode.mock.calls[0][1].to).toBe('shreyash@pitt.edu');
    expect(db.savePending).toHaveBeenCalledOnce();
    expect(content).toContain('@pitt.edu');
    expect(content).not.toContain('shreyash@pitt.edu');
  });

  it('stores only a hash of the address', async () => {
    await handleEmailSubmit(interaction, env, ctx, 'shreyash@pitt.edu');
    const saved = db.savePending.mock.calls[0][1];
    expect(saved.emailHash).toBe(await hashEmail(PEPPER, 'shreyash@pitt.edu'));
    expect(JSON.stringify(saved)).not.toContain('shreyash@pitt.edu');
  });

  it('turns away a domain that is not on the list', async () => {
    const response = await handleEmailSubmit(interaction, env, ctx, 'someone@gmail.com');
    expect(await contentOf(response)).toContain('@pitt.edu');
    expect(email.sendVerificationCode).not.toHaveBeenCalled();
  });

  it('turns away a malformed address', async () => {
    const response = await handleEmailSubmit(interaction, env, ctx, 'not-an-email');
    expect(await contentOf(response)).toMatch(/does not look like/i);
    expect(email.sendVerificationCode).not.toHaveBeenCalled();
  });

  it('refuses an address already claimed by someone else', async () => {
    db.findByEmailHash.mockResolvedValue({ user_id: 'someone-else' });
    const response = await handleEmailSubmit(interaction, env, ctx, 'shreyash@pitt.edu');
    expect(await contentOf(response)).toMatch(/already linked/i);
    expect(email.sendVerificationCode).not.toHaveBeenCalled();
  });

  it('lets the same member re-request a code for their own address', async () => {
    db.findByEmailHash.mockResolvedValue({ user_id: 'u1' });
    await handleEmailSubmit(interaction, env, ctx, 'shreyash@pitt.edu');
    expect(email.sendVerificationCode).toHaveBeenCalledOnce();
  });

  it('rate limits repeat requests', async () => {
    db.countRecentSends.mockResolvedValue(3);
    const response = await handleEmailSubmit(interaction, env, ctx, 'shreyash@pitt.edu');
    expect(await contentOf(response)).toMatch(/past hour/i);
    expect(email.sendVerificationCode).not.toHaveBeenCalled();
  });

  it('says so when no domains are configured', async () => {
    db.listDomains.mockResolvedValue([]);
    const response = await handleEmailSubmit(interaction, env, ctx, 'shreyash@pitt.edu');
    expect(await contentOf(response)).toMatch(/not set up/i);
  });

  it('still confirms to the member when the mail API is down', async () => {
    email.sendVerificationCode.mockRejectedValueOnce(new Error('Brevo 500'));
    const response = await handleEmailSubmit(interaction, env, ctx, 'shreyash@pitt.edu');
    expect(await contentOf(response)).toMatch(/code sent/i);
  });
});

describe('handleCodeSubmit', () => {
  /**
   * Builds a pending row for the test member.
   *
   * @param {object} overrides Fields to override.
   * @return {Promise<object>} A pending row.
   */
  async function pendingRow(overrides = {}) {
    return {
      guild_id: 'g1',
      user_id: 'u1',
      email_hash: 'hash',
      domain: 'pitt.edu',
      code_hash: await hashCode(PEPPER, 'g1', 'u1', '123456'),
      expires_at: Date.now() + 60_000,
      attempts: 0,
      ...overrides,
    };
  }

  it('grants the role on the right code', async () => {
    db.getPending.mockResolvedValue(await pendingRow());
    const response = await handleCodeSubmit(interaction, env, '123456');

    expect(discord.addRole).toHaveBeenCalledWith(env, 'g1', 'u1', 'role-verified');
    expect(db.markVerified).toHaveBeenCalledOnce();
    expect(await contentOf(response)).toMatch(/verified/i);
  });

  it('prefers the role attached to the matching domain', async () => {
    db.listDomains.mockResolvedValue([{ pattern: 'pitt.edu', role_id: 'role-student' }]);
    db.getPending.mockResolvedValue(await pendingRow());
    await handleCodeSubmit(interaction, env, '123456');
    expect(discord.addRole).toHaveBeenCalledWith(env, 'g1', 'u1', 'role-student');
  });

  it('counts a wrong code and reports the tries left', async () => {
    db.getPending.mockResolvedValue(await pendingRow({ attempts: 1 }));
    const response = await handleCodeSubmit(interaction, env, '000000');

    expect(db.bumpAttempts).toHaveBeenCalledOnce();
    expect(discord.addRole).not.toHaveBeenCalled();
    expect(await contentOf(response)).toContain('3 tries left');
  });

  it('clears the pending row once the tries run out', async () => {
    db.getPending.mockResolvedValue(await pendingRow({ attempts: 4 }));
    const response = await handleCodeSubmit(interaction, env, '000000');

    expect(db.clearPending).toHaveBeenCalledOnce();
    expect(await contentOf(response)).toMatch(/too many wrong guesses/i);
  });

  it('refuses a code that has already expired', async () => {
    db.getPending.mockResolvedValue(await pendingRow({ expires_at: Date.now() - 1 }));
    const response = await handleCodeSubmit(interaction, env, '123456');

    expect(db.clearPending).toHaveBeenCalledOnce();
    expect(discord.addRole).not.toHaveBeenCalled();
    expect(await contentOf(response)).toMatch(/expired/i);
  });

  it('handles a member with no pending code', async () => {
    db.getPending.mockResolvedValue(null);
    const response = await handleCodeSubmit(interaction, env, '123456');
    expect(await contentOf(response)).toMatch(/no code waiting/i);
  });

  it('does not record a verification when the role cannot be assigned', async () => {
    db.getPending.mockResolvedValue(await pendingRow());
    discord.addRole.mockRejectedValueOnce(new Error('Discord PUT -> 403'));

    const response = await handleCodeSubmit(interaction, env, '123456');
    expect(db.markVerified).not.toHaveBeenCalled();
    expect(await contentOf(response)).toMatch(/above it in server settings/i);
  });

  it('says so when no role is configured anywhere', async () => {
    db.getGuildConfig.mockResolvedValue(null);
    db.listDomains.mockResolvedValue([{ pattern: 'pitt.edu', role_id: null }]);
    db.getPending.mockResolvedValue(await pendingRow());

    const response = await handleCodeSubmit(interaction, env, '123456');
    expect(discord.addRole).not.toHaveBeenCalled();
    expect(await contentOf(response)).toMatch(/\/setup/);
  });
});
