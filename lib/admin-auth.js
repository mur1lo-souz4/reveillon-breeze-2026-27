const crypto = require("node:crypto");

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function getAdminConfig(env = process.env) {
  const email = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(env.ADMIN_PASSWORD || "");
  const sessionSecret = String(env.ADMIN_SESSION_SECRET || "");
  if (!email || password.length < 8 || sessionSecret.length < 32) return null;
  let additionalAdmins = [];
  if (env.ADMIN_ADDITIONAL_USERS) {
    try {
      additionalAdmins = JSON.parse(env.ADMIN_ADDITIONAL_USERS);
    } catch {
      return null;
    }
    if (!Array.isArray(additionalAdmins)) return null;
    additionalAdmins = additionalAdmins.map(admin => {
      const adminEmail = typeof admin === "string" ? admin : admin && admin.email;
      if (typeof adminEmail !== "string") return null;
      const normalizedEmail = adminEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) return null;
      return { email: normalizedEmail, password };
    });
    if (additionalAdmins.some(admin => !admin)) return null;
  }
  const admins = [{ email, password }, ...additionalAdmins]
    .filter((admin, index, list) => list.findIndex(item => item.email === admin.email) === index);
  return { email, password, admins, sessionSecret };
}

function digest(value) {
  return crypto.createHash("sha256").update(value).digest();
}

function safeEqual(left, right) {
  return crypto.timingSafeEqual(digest(left), digest(right));
}

function verifyAdminCredentials(email, password, config) {
  if (!config || typeof email !== "string" || typeof password !== "string") return false;
  const normalizedEmail = email.trim().toLowerCase();
  let matched = false;
  for (const admin of config.admins) {
    const emailMatches = safeEqual(normalizedEmail, admin.email);
    const passwordMatches = safeEqual(password, admin.password);
    matched = (emailMatches && passwordMatches) || matched;
  }
  return matched;
}

function sign(payload, secret) {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

function createAdminSession(email, secret, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({
    email: email.trim().toLowerCase(),
    expiresAt: now + SESSION_TTL_MS,
  })).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

function verifyAdminSession(session, email, secret, now = Date.now()) {
  if (typeof session !== "string" || !secret || !email) return false;
  const [payload, signature, extra] = session.split(".");
  if (!payload || !signature || extra !== undefined) return false;
  if (!safeEqual(signature, sign(payload, secret))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.email === email.trim().toLowerCase()
      && Number.isFinite(data.expiresAt)
      && data.expiresAt > now;
  } catch {
    return false;
  }
}

function getAdminSessionEmail(session, config, now = Date.now()) {
  if (!config) return null;
  for (const admin of config.admins) {
    if (verifyAdminSession(session, admin.email, config.sessionSecret, now)) return admin.email;
  }
  return null;
}

module.exports = {
  SESSION_TTL_MS,
  createAdminSession,
  getAdminSessionEmail,
  getAdminConfig,
  verifyAdminCredentials,
  verifyAdminSession,
};
