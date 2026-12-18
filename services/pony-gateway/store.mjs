import crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const MIN_PASSWORD_LENGTH = 8;

export function hashPassword(plainPassword) {
  const pwd = String(plainPassword ?? "");
  if (pwd.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`密码长度至少为 ${MIN_PASSWORD_LENGTH} 位`);
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .scryptSync(pwd, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
    .toString("hex");
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived}`;
}

export function verifyPassword(plainPassword, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const actualBuf = crypto.scryptSync(String(plainPassword ?? ""), salt, expectedHex.length / 2, {
    N,
    r,
    p,
  });
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function normalizeEmail(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase();
}

export function normalizeTeamId(raw, fallback = "default-team") {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || fallback;
}

export class GatewayStore {
  constructor(dbPath) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  close() {
    this.db.close();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT,
        team_id TEXT NOT NULL,
        container_name TEXT NOT NULL UNIQUE,
        container_port INTEGER NOT NULL UNIQUE,
        daemon_password TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_identities (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        issuer TEXT NOT NULL,
        subject TEXT NOT NULL,
        email TEXT,
        display_name TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(issuer, subject)
      );

      CREATE TABLE IF NOT EXISTS sessions (
        sid TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_identities_user ON user_identities(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    `);

    // Non-destructive migration for existing databases created before password_hash existed
    const cols = this.db.prepare("PRAGMA table_info(users)").all();
    if (!cols.some((c) => c.name === "password_hash")) {
      this.db.exec("ALTER TABLE users ADD COLUMN password_hash TEXT;");
    }
  }

  getUser(userId) {
    const row = this.db.prepare("SELECT * FROM users WHERE user_id = ? LIMIT 1").get(userId);
    return row ? this.mapUser(row) : null;
  }

  getUserByEmail(rawEmail) {
    const email = normalizeEmail(rawEmail);
    if (!email) return null;
    const row = this.db.prepare("SELECT * FROM users WHERE email = ? LIMIT 1").get(email);
    return row ? this.mapUser(row) : null;
  }

  listUsers() {
    return this.db
      .prepare("SELECT * FROM users ORDER BY created_at DESC")
      .all()
      .map((row) => this.mapUser(row));
  }

  createInternalUser({ email, displayName, passwordHash = null, teamId, portStart = 26800 }) {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail || !normalizedEmail.includes("@")) {
      throw new Error("请输入有效的邮箱地址");
    }
    if (this.getUserByEmail(normalizedEmail)) {
      throw new Error("该邮箱已被注册");
    }
    const nowIso = new Date().toISOString();
    const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
    const baseSlug =
      (normalizedEmail.split("@")[0] || userId)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 20) || "user";
    const hashSuffix = crypto.createHash("sha256").update(userId).digest("hex").slice(0, 6);
    const slug = `${baseSlug}-${hashSuffix}`;
    const containerName = `pony-user-${slug}`;
    const daemonPassword = crypto.randomBytes(24).toString("hex");
    const port = this.allocatePort(portStart);
    const cleanName = String(displayName || normalizedEmail.split("@")[0] || "User").trim();
    const cleanTeam = normalizeTeamId(teamId, "default-team");

    this.db
      .prepare(
        `INSERT INTO users (
          user_id, slug, email, display_name, password_hash, team_id,
          container_name, container_port, daemon_password, created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        userId,
        slug,
        normalizedEmail,
        cleanName,
        passwordHash,
        cleanTeam,
        containerName,
        port,
        daemonPassword,
        nowIso,
        nowIso,
      );
    return this.getUser(userId);
  }

  registerLocalUser({ email, password, displayName, teamId = "default-team", portStart = 26800 }) {
    const passwordHash = hashPassword(password);
    return this.createInternalUser({
      email,
      displayName,
      passwordHash,
      teamId,
      portStart,
    });
  }

  authenticateLocalUser({ email, password }) {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail || !password) return null;
    const row = this.db.prepare("SELECT * FROM users WHERE email = ? LIMIT 1").get(normalizedEmail);
    if (!row || !row.password_hash) return null;
    if (!verifyPassword(password, String(row.password_hash))) return null;
    this.touchLastSeen(String(row.user_id));
    return this.getUser(String(row.user_id));
  }

  setUserPassword(userId, newPassword, { currentPassword } = {}) {
    const row = this.db.prepare("SELECT * FROM users WHERE user_id = ? LIMIT 1").get(userId);
    if (!row) throw new Error("账号不存在");
    if (row.password_hash) {
      if (!currentPassword || !verifyPassword(currentPassword, String(row.password_hash))) {
        throw new Error("当前密码不正确");
      }
    }
    const nextHash = hashPassword(newPassword);
    this.db
      .prepare("UPDATE users SET password_hash = ?, last_seen_at = ? WHERE user_id = ?")
      .run(nextHash, new Date().toISOString(), userId);
    return this.getUser(userId);
  }

  findUserByIdentity(issuer, subject) {
    const row = this.db
      .prepare(
        `SELECT u.* FROM user_identities i
         JOIN users u ON u.user_id = i.user_id
         WHERE i.issuer = ? AND i.subject = ?
         LIMIT 1`,
      )
      .get(issuer, subject);
    return row ? this.mapUser(row) : null;
  }

  listUserIdentities(userId) {
    return this.db
      .prepare("SELECT * FROM user_identities WHERE user_id = ? ORDER BY created_at ASC")
      .all(userId)
      .map((row) => this.mapIdentity(row));
  }

  linkIdentity(userId, { providerId, issuer, subject, email = "", displayName = "" }) {
    const owner = this.findUserByIdentity(issuer, subject);
    if (owner) {
      if (owner.userId === userId) {
        return { linked: true, alreadyLinked: true };
      }
      throw new Error("该外部账号已经绑定到其他 Pony 账号，无法重复绑定");
    }
    const id = `id_${crypto.randomBytes(8).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO user_identities (
          id, user_id, provider_id, issuer, subject, email, display_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
        providerId,
        issuer,
        subject,
        normalizeEmail(email),
        String(displayName || "").trim(),
        new Date().toISOString(),
      );
    return { linked: true, alreadyLinked: false, id };
  }

  unlinkIdentity(userId, identityId) {
    const row = this.db.prepare("SELECT * FROM users WHERE user_id = ? LIMIT 1").get(userId);
    if (!row) throw new Error("账号不存在");
    const identities = this.listUserIdentities(userId);
    const target = identities.find((i) => i.id === identityId);
    if (!target) throw new Error("未找到对应的外部绑定记录");

    const hasPassword = Boolean(row.password_hash);
    if (!hasPassword && identities.length <= 1) {
      throw new Error("这是你唯一的登录方式，请先设置本站密码或绑定其他渠道后再解绑");
    }
    this.db
      .prepare("DELETE FROM user_identities WHERE id = ? AND user_id = ?")
      .run(identityId, userId);
    return true;
  }

  /**
   * Resolves an OIDC login into an internal `users` row:
   * 1. Existing `(issuer, subject)` binding -> returns that exact internal user.
   * 2. No binding yet + email matches existing internal user:
   *    - If `autoLinkVerifiedEmail && emailVerified`: links & returns that user.
   *    - Otherwise throws a safe guidance error (prevents pre-account takeover).
   * 3. Brand-new user -> creates internal user (`password_hash = NULL`) + binds identity.
   */
  resolveOrCreateOidcUser({
    providerId,
    issuer,
    subject,
    email,
    displayName,
    teamId = "default-team",
    emailVerified = false,
    autoLinkVerifiedEmail = false,
    portStart = 26800,
  }) {
    const existingByIdentity = this.findUserByIdentity(issuer, subject);
    if (existingByIdentity) {
      this.touchLastSeen(existingByIdentity.userId);
      return this.getUser(existingByIdentity.userId);
    }

    const normalizedEmail = normalizeEmail(email);
    const existingByEmail = this.getUserByEmail(normalizedEmail);
    if (existingByEmail) {
      if (autoLinkVerifiedEmail && emailVerified) {
        this.linkIdentity(existingByEmail.userId, {
          providerId,
          issuer,
          subject,
          email: normalizedEmail,
          displayName,
        });
        this.touchLastSeen(existingByEmail.userId);
        return this.getUser(existingByEmail.userId);
      }
      throw new Error(
        `邮箱 ${normalizedEmail} 已存在 Pony 账号。为保障安全，请先使用原方式登录后，在「账号与绑定」页面绑定该外部身份。`,
      );
    }

    const created = this.createInternalUser({
      email: normalizedEmail,
      displayName,
      passwordHash: null,
      teamId,
      portStart,
    });
    this.linkIdentity(created.userId, {
      providerId,
      issuer,
      subject,
      email: normalizedEmail,
      displayName,
    });
    return created;
  }

  touchLastSeen(userId) {
    this.db
      .prepare("UPDATE users SET last_seen_at = ? WHERE user_id = ?")
      .run(new Date().toISOString(), userId);
  }

  allocatePort(portStart) {
    const row = this.db.prepare("SELECT MAX(container_port) AS max_port FROM users").get();
    const maxPort = row && row.max_port !== null ? Number(row.max_port) : portStart - 1;
    return Math.max(portStart, maxPort + 1);
  }

  createSession(userId, ttlMs = 7 * 24 * 3600 * 1000) {
    const sid = crypto.randomBytes(24).toString("hex");
    const now = Date.now();
    this.db
      .prepare("INSERT INTO sessions (sid, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .run(sid, userId, now + ttlMs, new Date(now).toISOString());
    return { sid, expiresAt: now + ttlMs };
  }

  getSessionUser(sid) {
    const now = Date.now();
    this.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
    const row = this.db
      .prepare(
        `SELECT u.* FROM sessions s
         JOIN users u ON u.user_id = s.user_id
         WHERE s.sid = ? AND s.expires_at >= ?
         LIMIT 1`,
      )
      .get(sid, now);
    return row ? this.mapUser(row) : null;
  }

  deleteSession(sid) {
    this.db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
  }

  mapUser(row) {
    return {
      userId: String(row.user_id),
      slug: String(row.slug),
      email: String(row.email),
      displayName: String(row.display_name),
      hasPassword: Boolean(row.password_hash),
      teamId: String(row.team_id),
      containerName: String(row.container_name),
      containerPort: Number(row.container_port),
      daemonPassword: String(row.daemon_password),
      createdAt: String(row.created_at),
      lastSeenAt: String(row.last_seen_at),
    };
  }

  mapIdentity(row) {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      providerId: String(row.provider_id),
      issuer: String(row.issuer),
      subject: String(row.subject),
      email: String(row.email || ""),
      displayName: String(row.display_name || ""),
      createdAt: String(row.created_at),
    };
  }
}
