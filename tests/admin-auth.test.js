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

test("admin config requires an 8-character password and 32-character session secret", () => {
  assert.equal(getAdminConfig(env).email, "mlyses@gmail.com");
  assert.equal(getAdminConfig({ ...env, ADMIN_PASSWORD: "Breeze27" }).password, "Breeze27");
  assert.equal(getAdminConfig({ ...env, ADMIN_PASSWORD: "Breeze2" }), null);
  assert.equal(getAdminConfig({ ...env, ADMIN_SESSION_SECRET: "short" }), null);
});

test("admin credentials are case-insensitive by email and exact by password", () => {
  const config = getAdminConfig(env);
  assert.equal(verifyAdminCredentials("MLYSES@gmail.com", env.ADMIN_PASSWORD, config), true);
  assert.equal(verifyAdminCredentials(env.ADMIN_EMAIL, "wrong-password", config), false);
  assert.equal(verifyAdminCredentials("other@example.com", env.ADMIN_PASSWORD, config), false);
});

test("additional admins use the shared password and signed sessions", () => {
  const config = getAdminConfig({
    ...env,
    ADMIN_ADDITIONAL_USERS: JSON.stringify(["bccarneiro13@hotmail.com"]),
  });
  assert.equal(verifyAdminCredentials("BCCARNEIRO13@hotmail.com", env.ADMIN_PASSWORD, config), true);
  assert.equal(verifyAdminCredentials("bccarneiro13@hotmail.com", "Other27!", config), false);

  const session = createAdminSession("bccarneiro13@hotmail.com", config.sessionSecret);
  assert.equal(getAdminSessionEmail(session, config), "bccarneiro13@hotmail.com");
  assert.equal(getAdminSessionEmail(session, getAdminConfig(env)), null);
});

test("legacy additional-admin entries also use the shared password", () => {
  const config = getAdminConfig({
    ...env,
    ADMIN_ADDITIONAL_USERS: JSON.stringify([
      { email: "bccarneiro13@hotmail.com", password: "OldPassword27!" },
    ]),
  });
  assert.equal(verifyAdminCredentials("bccarneiro13@hotmail.com", env.ADMIN_PASSWORD, config), true);
  assert.equal(verifyAdminCredentials("bccarneiro13@hotmail.com", "OldPassword27!", config), false);
});

test("invalid additional admin configuration disables admin auth", () => {
  assert.equal(getAdminConfig({ ...env, ADMIN_ADDITIONAL_USERS: "not-json" }), null);
  assert.equal(getAdminConfig({
    ...env,
    ADMIN_ADDITIONAL_USERS: JSON.stringify(["not-an-email"]),
  }), null);
});

test("duplicate admin emails are ignored instead of disabling admin auth", () => {
  const config = getAdminConfig({
    ...env,
    ADMIN_ADDITIONAL_USERS: JSON.stringify(["MLYSES@gmail.com", "bccarneiro13@hotmail.com", "bccarneiro13@hotmail.com"]),
  });
  assert.deepEqual(config.admins.map(admin => admin.email), ["mlyses@gmail.com", "bccarneiro13@hotmail.com"]);
  assert.equal(verifyAdminCredentials("mlyses@gmail.com", env.ADMIN_PASSWORD, config), true);
  assert.equal(verifyAdminCredentials("bccarneiro13@hotmail.com", env.ADMIN_PASSWORD, config), true);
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
