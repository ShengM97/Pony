import crypto from "node:crypto";
import { normalizeEmail, normalizeTeamId } from "./store.mjs";

/**
 * Standard OIDC Authorization Code + PKCE (S256) client supporting both:
 * - login (`mode: "login"`)
 * - authenticated account linking (`mode: "link"`, `linkUserId`)
 *
 * Works with any external OIDC Provider (Google, Feishu/Lark, Keycloak, Authentik, Okta,
 * Authelia, Zitadel, Entra ID) as well as built-in Dev OIDC providers for local multi-IdP testing.
 */
export class OidcClient {
  constructor(config) {
    this.id = config.id || "oidc";
    this.label = config.label || config.id || "OIDC";
    this.issuer = config.issuer.replace(/\/+$/, "");
    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret || "";
    this.redirectUri = config.redirectUri;
    this.scopes = config.scopes || "openid profile email";
    this.teamClaim = config.teamClaim || "team";
    this.defaultTeam = config.defaultTeam || "default-team";
    this.discoveryCache = null;
    this.pendingStates = new Map();
  }

  hasPendingState(state) {
    return this.pendingStates.has(state);
  }

  async discover() {
    if (this.discoveryCache) return this.discoveryCache;
    const url = `${this.issuer}/.well-known/openid-configuration`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`OIDC discovery failed (${res.status}) at ${url}`);
    }
    this.discoveryCache = await res.json();
    return this.discoveryCache;
  }

  async createAuthorizationUrl({
    loginHint,
    mode = "login",
    linkUserId = null,
    extraParams = {},
  } = {}) {
    const meta = await this.discover();
    const state = crypto.randomBytes(18).toString("base64url");
    const nonce = crypto.randomBytes(18).toString("base64url");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

    this.prunePendingStates();
    this.pendingStates.set(state, {
      mode,
      linkUserId,
      nonce,
      codeVerifier,
      expiresAt: Date.now() + 10 * 60_000,
    });

    const authUrl = new URL(meta.authorization_endpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", this.clientId);
    authUrl.searchParams.set("redirect_uri", this.redirectUri);
    authUrl.searchParams.set("scope", this.scopes);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("nonce", nonce);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    if (loginHint) {
      authUrl.searchParams.set("login_hint", loginHint);
    }
    for (const [k, v] of Object.entries(extraParams)) {
      if (v) authUrl.searchParams.set(k, v);
    }
    return authUrl.toString();
  }

  async exchangeCode({ code, state }) {
    const pending = this.pendingStates.get(state);
    if (!pending || pending.expiresAt < Date.now()) {
      throw new Error("登录状态已过期或无效，请重新发起授权。");
    }
    this.pendingStates.delete(state);

    const meta = await this.discover();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.redirectUri,
      client_id: this.clientId,
      code_verifier: pending.codeVerifier,
    });
    if (this.clientSecret) {
      body.set("client_secret", this.clientSecret);
    }

    const tokenRes = await fetch(meta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
    });
    if (!tokenRes.ok) {
      const detail = await tokenRes.text().catch(() => "");
      throw new Error(`OIDC token exchange failed (${tokenRes.status}): ${detail.slice(0, 200)}`);
    }
    const tokens = await tokenRes.json();
    const claims = await this.loadClaims(meta, tokens, pending.nonce);
    const identity = buildOidcIdentity(this, claims);
    return {
      ...identity,
      mode: pending.mode,
      linkUserId: pending.linkUserId,
    };
  }

  async loadClaims(meta, tokens, expectedNonce) {
    let claims = {};
    if (tokens.id_token) {
      claims = decodeJwtPayload(tokens.id_token);
      if (claims.nonce && claims.nonce !== expectedNonce) {
        throw new Error("OIDC id_token nonce mismatch.");
      }
    }
    if (meta.userinfo_endpoint && tokens.access_token) {
      const userRes = await fetch(meta.userinfo_endpoint, {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
          Accept: "application/json",
        },
      });
      if (userRes.ok) {
        const userinfo = await userRes.json();
        claims = { ...claims, ...userinfo };
      }
    }
    return claims;
  }

  prunePendingStates() {
    const now = Date.now();
    for (const [k, v] of this.pendingStates) {
      if (v.expiresAt < now) this.pendingStates.delete(k);
    }
  }
}

function buildOidcIdentity(client, claims) {
  const subject = String(claims.sub || claims.email || "").trim();
  if (!subject) {
    throw new Error("OIDC response did not include a user subject (sub/email).");
  }
  const email = normalizeEmail(claims.email || `${subject}@pony.local`);
  const displayName = String(
    claims.name || claims.preferred_username || email.split("@")[0] || subject,
  ).trim();
  const rawTeam = claims[client.teamClaim] ?? claims.hd ?? claims.org;
  const teamStr = Array.isArray(rawTeam)
    ? String(rawTeam[0] || "")
    : String(rawTeam || client.defaultTeam);
  return {
    providerId: client.id,
    issuer: client.issuer,
    subject,
    email,
    emailVerified: claims.email_verified === true || claims.email_verified === "true",
    displayName,
    teamId: normalizeTeamId(teamStr, client.defaultTeam),
    rawClaims: claims,
  };
}

function decodeJwtPayload(jwt) {
  const parts = String(jwt).split(".");
  if (parts.length < 2) return {};
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

/**
 * Built-in standards-compliant Dev OIDC Provider scoped by slug (e.g. `google`, `feishu`)
 * so local development & E2E tests can bind multiple distinct external IdPs to one internal account.
 */
export class DevOidcProvider {
  constructor(baseUrl, slug, label) {
    this.slug = slug;
    this.label = label;
    this.issuer = `${baseUrl.replace(/\/+$/, "")}/dev-oidc/${slug}`;
    this.codes = new Map();
    this.tokens = new Map();
  }

  discoveryDocument() {
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/authorize`,
      token_endpoint: `${this.issuer}/token`,
      userinfo_endpoint: `${this.issuer}/userinfo`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      code_challenge_methods_supported: ["S256"],
    };
  }

  issueCode({ sub, email, name, team, redirectUri, codeChallenge, nonce }) {
    const code = crypto.randomBytes(20).toString("base64url");
    this.codes.set(code, {
      sub,
      email: normalizeEmail(email),
      name,
      team,
      redirectUri,
      codeChallenge,
      nonce,
      expiresAt: Date.now() + 5 * 60_000,
    });
    return code;
  }

  exchangeToken({ code, codeVerifier, redirectUri }) {
    const rec = this.codes.get(code);
    if (!rec || rec.expiresAt < Date.now()) {
      return { error: "invalid_grant", error_description: "Code expired or unknown" };
    }
    this.codes.delete(code);
    if (rec.redirectUri !== redirectUri) {
      return { error: "invalid_grant", error_description: "redirect_uri mismatch" };
    }
    if (rec.codeChallenge) {
      const expected = crypto
        .createHash("sha256")
        .update(codeVerifier || "")
        .digest("base64url");
      if (expected !== rec.codeChallenge) {
        return { error: "invalid_grant", error_description: "PKCE verification failed" };
      }
    }

    const accessToken = crypto.randomBytes(24).toString("base64url");
    const claims = {
      iss: this.issuer,
      sub: rec.sub,
      email: rec.email,
      email_verified: true,
      name: rec.name,
      team: rec.team,
      nonce: rec.nonce,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    this.tokens.set(accessToken, claims);

    const headerB64 = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString(
      "base64url",
    );
    const payloadB64 = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 3600,
      id_token: `${headerB64}.${payloadB64}.dev`,
    };
  }

  getUserinfo(accessToken) {
    return this.tokens.get(accessToken) ?? null;
  }
}

export class OidcRegistry {
  constructor() {
    this.providers = new Map();
    this.devProvidersBySlug = new Map();
  }

  registerExternal(config) {
    const client = new OidcClient(config);
    this.providers.set(client.id, {
      id: client.id,
      label: client.label,
      issuer: client.issuer,
      isDev: false,
      client,
      devProvider: null,
    });
  }

  registerDev(baseUrl, { id, slug, label, defaultTeam }) {
    const devProvider = new DevOidcProvider(baseUrl, slug, label);
    const client = new OidcClient({
      id,
      label,
      issuer: devProvider.issuer,
      clientId: `pony-dev-${slug}`,
      redirectUri: `${baseUrl.replace(/\/+$/, "")}/auth/callback/${id}`,
      defaultTeam,
    });
    this.devProvidersBySlug.set(slug, devProvider);
    this.providers.set(id, {
      id,
      label,
      issuer: devProvider.issuer,
      isDev: true,
      client,
      devProvider,
    });
  }

  listProviders() {
    return [...this.providers.values()].map((p) => ({
      id: p.id,
      label: p.label,
      issuer: p.issuer,
      isDev: p.isDev,
    }));
  }

  getProvider(providerId) {
    if (!providerId) {
      const first = this.providers.values().next();
      return first.done ? null : first.value;
    }
    return this.providers.get(providerId) ?? null;
  }

  getDevProvider(slug) {
    return this.devProvidersBySlug.get(slug) ?? null;
  }

  findProviderByState(state) {
    for (const entry of this.providers.values()) {
      if (entry.client.hasPendingState(state)) return entry;
    }
    return null;
  }
}
