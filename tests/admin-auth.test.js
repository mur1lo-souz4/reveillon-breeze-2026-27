const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SESSION_TTL_MS,
  createAdminSession,
  getAdminSessionEmail,
  getAdminConfig,
  verifyAdminCredentials,
  verifyAdminSession,
} = require("../lib/admin-auth");

const env = {
  ADMIN_EMAIL: "mlyses@gmail.com",
  ADMIN_PASSWORD: "TestOnly!Passphrase2027",
  ADMIN_SESSION_SECRET: "test-only-session-secret-with-at-least-32-characters",
};

test("admin config requires a long password and session secret", () => {
  assert.equal(getAdminConfig(env).email, "mlyses@gmail.com");
  assert.equal(getAdminConfig({ ...env, ADMIN_PASSWORD: "breeze27" }), null);
  assert.equal(getAdminConfig({ ...env, ADMIN_SESSION_SECRET: "short" }), null);
});

test("admin credentials are case-insensitive by email and exact by password", () => {
  const config = getAdminConfig(env);
  assert.equal(verifyAdminCredentials("MLYSES@gmail.com", env.ADMIN_PASSWORD, config), true);
  assert.equal(verifyAdminCredentials(env.ADMIN_EMAIL, "wrong-password", config), false);
  assert.equal(verifyAdminCredentials("other@example.com", env.ADMIN_PASSWORD, config), false);
});

test("additional admins have independent credentials and signed sessions", () => {
  const additionalPassword = "Another!SecurePass2027";
  const config = getAdminConfig({
    ...env,
    ADMIN_ADDITIONAL_USERS: JSON.stringify([
      { email: "bccarneiro13@hotmail.com", password: additionalPassword },
    ]),
  });
  assert.equal(verifyAdminCredentials("BCCARNEIRO13@hotmail.com", additionalPassword, config), true);
  assert.equal(verifyAdminCredentials("bccarneiro13@hotmail.com", env.ADMIN_PASSWORD, config), false);
  assert.equal(verifyAdminCredentials("mlyses@gmail.com", additionalPassword, config), false);

  const session = createAdminSession("bccarneiro13@hotmail.com", config.sessionSecret);
  assert.equal(getAdminSessionEmail(session, config), "bccarneiro13@hotmail.com");
  assert.equal(getAdminSessionEmail(session, getAdminConfig(env)), null);
});

test("invalid or duplicate additional admin configuration disables admin auth", () => {
  assert.equal(getAdminConfig({ ...env, ADMIN_ADDITIONAL_USERS: "not-json" }), null);
  assert.equal(getAdminConfig({
    ...env,
    ADMIN_ADDITIONAL_USERS: JSON.stringify([{ email: "new@example.com", password: "short" }]),
  }), null);
  assert.equal(getAdminConfig({
    ...env,
    ADMIN_ADDITIONAL_USERS: JSON.stringify([{ email: env.ADMIN_EMAIL, password: "Another!SecurePass2027" }]),
  }), null);
});

test("admin sessions are signed and expire", () => {
  const now = 1_000_000;
  const session = createAdminSession(env.ADMIN_EMAIL, env.ADMIN_SESSION_SECRET, now);
  assert.equal(verifyAdminSession(session, env.ADMIN_EMAIL, env.ADMIN_SESSION_SECRET, now), true);
  assert.equal(verifyAdminSession(`${session}x`, env.ADMIN_EMAIL, env.ADMIN_SESSION_SECRET, now), false);
  assert.equal(verifyAdminSession(session, env.ADMIN_EMAIL, "wrong-secret", now), false);
  assert.equal(verifyAdminSession(session, "other@example.com", env.ADMIN_SESSION_SECRET, now), false);
  assert.equal(verifyAdminSession(session, env.ADMIN_EMAIL, env.ADMIN_SESSION_SECRET, now + SESSION_TTL_MS), false);
});
