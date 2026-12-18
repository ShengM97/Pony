import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OidcRegistry } from "./oidc.mjs";
import { KubernetesContainerDriver, PodmanDockerDriver } from "./orchestrator.mjs";
import { proxyHttpToContainer, proxyWsToContainer } from "./proxy.mjs";
import { GatewayStore } from "./store.mjs";
import {
  formatClientSessionKey,
  renderAccountPage,
  renderClientResetPage,
  renderClientStorageGuardScript,
  renderDevOidcConsentPage,
  renderLoginPage,
  renderProvisioningPage,
  renderRegisterPage,
} from "./views.mjs";

const SESSION_COOKIE_NAME = "pony_session";
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_FORM_BODY_BYTES = 16 * 1024;
const CLEAR_STORAGE_HEADER = '"storage"';

function loadOrCreateSessionSecret(dataDir, explicitSecret) {
  if (explicitSecret) return explicitSecret;
  if (!dataDir || dataDir === ":memory:") {
    return crypto.randomBytes(32).toString("hex");
  }
  mkdirSync(dataDir, { recursive: true });
  const secretPath = path.join(dataDir, "session.secret");
  if (existsSync(secretPath)) {
    const existing = readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) return existing;
  }
  const fresh = crypto.randomBytes(32).toString("hex");
  writeFileSync(secretPath, `${fresh}\n`, { mode: 0o600 });
  return fresh;
}

function signSessionId(sid, secret) {
  const sig = crypto.createHmac("sha256", secret).update(sid).digest("base64url");
  return `${sid}.${sig}`;
}

function verifySignedSessionCookie(rawValue, secret) {
  if (!rawValue || typeof rawValue !== "string") return null;
  const dot = rawValue.indexOf(".");
  if (dot <= 0) return null;
  const sid = rawValue.slice(0, dot);
  const sig = rawValue.slice(dot + 1);
  if (!sid || !sig) return null;
  const expected = crypto.createHmac("sha256", secret).update(sid).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  return sid;
}

function parseCookies(cookieHeader) {
  const map = new Map();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    try {
      map.set(name, decodeURIComponent(value));
    } catch {
      map.set(name, value);
    }
  }
  return map;
}

function formatSessionCookie(value, { maxAgeSeconds, secure }) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function readFormBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_FORM_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
    req.on("error", reject);
  });
}

function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(html);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function redirect(res, location, extraHeaders = {}) {
  res.writeHead(302, {
    Location: location,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end();
}

function assertSameOriginPost(req, publicBaseUrl) {
  const origin = req.headers.origin;
  if (!origin) return;
  const expected = new URL(publicBaseUrl).origin;
  if (origin !== expected) {
    throw new Error("Cross-origin form submission rejected");
  }
}

function envOpt(optionsVal, envKey, fallback) {
  if (optionsVal !== undefined) return optionsVal;
  const fromEnv = process.env[envKey];
  return fromEnv !== undefined && fromEnv !== "" ? fromEnv : fallback;
}

function parseExternalProviders(options) {
  if (Array.isArray(options.oidcProviders)) return options.oidcProviders;
  const rawJson = process.env.PONY_OIDC_PROVIDERS_JSON;
  if (rawJson) {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) return parsed;
  }
  const singleIssuer = String(envOpt(options.oidcIssuer, "PONY_OIDC_ISSUER", "")).trim();
  if (!singleIssuer) return [];
  return [
    {
      id: "oidc",
      label: String(envOpt(options.providerLabel, "PONY_OIDC_LABEL", "统一账号 (OIDC)")),
      issuer: singleIssuer,
      clientId: String(envOpt(options.oidcClientId, "PONY_OIDC_CLIENT_ID", "")).trim(),
      clientSecret: String(envOpt(options.oidcClientSecret, "PONY_OIDC_CLIENT_SECRET", "")),
      scopes: String(envOpt(options.oidcScopes, "PONY_OIDC_SCOPES", "openid profile email")),
      teamClaim: String(envOpt(options.oidcTeamClaim, "PONY_OIDC_TEAM_CLAIM", "team")),
    },
  ];
}

function resolveGatewayConfig(options) {
  const host = envOpt(options.host, "PONY_GATEWAY_HOST", "127.0.0.1");
  const port = Number(envOpt(options.port, "PONY_GATEWAY_PORT", 18080));
  const dataDir = envOpt(
    options.dataDir,
    "PONY_GATEWAY_DATA_DIR",
    path.resolve("data/pony-gateway"),
  );
  const defaultDb = dataDir === ":memory:" ? ":memory:" : path.join(dataDir, "gateway.sqlite");
  const externalProviders = parseExternalProviders(options);
  const devOidcEnabled =
    externalProviders.length === 0 && (options.devOidc ?? process.env.PONY_DEV_OIDC !== "false");
  const canonicalHost = host === "127.0.0.1" ? "localhost" : host;
  const defaultBase = port > 0 ? `http://${canonicalHost}:${port}` : "";

  return {
    host,
    port,
    dataDir,
    dbPath: options.dbPath ?? defaultDb,
    portStart: Number(envOpt(options.portStart, "PONY_USER_PORT_START", 26800)),
    sessionSecret: loadOrCreateSessionSecret(
      dataDir,
      envOpt(options.sessionSecret, "PONY_SESSION_SECRET", ""),
    ),
    externalProviders,
    devOidcEnabled,
    allowLocalAuth: options.allowLocalAuth ?? process.env.PONY_LOCAL_AUTH_ENABLED !== "false",
    allowTeamSelection:
      options.allowTeamSelection ??
      (devOidcEnabled || process.env.PONY_ALLOW_TEAM_SELECTION === "true"),
    autoLinkVerifiedEmail:
      options.autoLinkVerifiedEmail ?? process.env.PONY_OIDC_AUTO_LINK_VERIFIED_EMAIL === "true",
    publicBaseUrl: String(
      envOpt(options.publicBaseUrl, "PONY_PUBLIC_BASE_URL", defaultBase),
    ).replace(/\/+$/, ""),
    defaultTeam: String(envOpt(options.defaultTeam, "PONY_DEFAULT_TEAM", "default-team")),
  };
}

function createDriver(options, cfg) {
  if (options.driver) return options.driver;
  const driverType = options.driverType ?? process.env.PONY_CONTAINER_DRIVER ?? "podman";
  if (driverType === "kubernetes") {
    return new KubernetesContainerDriver({
      namespace: options.k8sNamespace,
      image: options.userImage,
    });
  }
  return new PodmanDockerDriver({
    bin: options.containerBin,
    image: options.userImage,
    publicBaseUrl: cfg.publicBaseUrl || `http://localhost:${cfg.port}`,
    teamMemoryWritable: options.teamMemoryWritable,
  });
}

function buildOidcRegistry(cfg, baseUrl) {
  const registry = new OidcRegistry();
  if (cfg.devOidcEnabled) {
    registry.registerDev(baseUrl, {
      id: "dev-google",
      slug: "google",
      label: "Google (Dev 模拟)",
      defaultTeam: cfg.defaultTeam,
    });
    registry.registerDev(baseUrl, {
      id: "dev-feishu",
      slug: "feishu",
      label: "飞书 (Dev 模拟)",
      defaultTeam: cfg.defaultTeam,
    });
    return registry;
  }

  for (const p of cfg.externalProviders) {
    if (!p.issuer || !p.clientId) {
      throw new Error(`OIDC provider "${p.id || "oidc"}" requires issuer and clientId.`);
    }
    const id = String(p.id || "oidc");
    registry.registerExternal({
      id,
      label: p.label || id,
      issuer: p.issuer,
      clientId: p.clientId,
      clientSecret: p.clientSecret || "",
      redirectUri: p.redirectUri || `${baseUrl}/auth/callback/${id}`,
      scopes: p.scopes || "openid profile email",
      teamClaim: p.teamClaim || "team",
      defaultTeam: cfg.defaultTeam,
    });
  }
  return registry;
}

async function issueSessionAndRedirect(res, user, ctx) {
  const session = ctx.store.createSession(user.userId, SESSION_TTL_MS);
  const setCookie = formatSessionCookie(signSessionId(session.sid, ctx.cfg.sessionSecret), {
    maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000),
    secure: ctx.publicBaseUrl.startsWith("https://"),
  });
  const containerState = await ctx.driver.inspectState(user.containerName);
  redirect(res, containerState === "running" ? "/" : "/provisioning", {
    "Set-Cookie": setCookie,
    "Clear-Site-Data": CLEAR_STORAGE_HEADER,
  });
}

async function handleDevOidcAuthorizePost(req, res, devProvider) {
  const form = await readFormBody(req);
  const email = String(form.get("email") || "")
    .trim()
    .toLowerCase();
  const redirectUri = String(form.get("redirect_uri") || "").trim();
  if (!email || !redirectUri) {
    sendJson(res, 400, { error: "Missing email or redirect_uri" });
    return;
  }
  const code = devProvider.issueCode({
    sub: String(form.get("sub") || `${devProvider.slug}_${email}`).trim(),
    email,
    name: String(form.get("name") || email.split("@")[0] || "User").trim(),
    team: String(form.get("team") || "default-team").trim(),
    redirectUri,
    codeChallenge: String(form.get("code_challenge") || "").trim(),
    nonce: String(form.get("nonce") || "").trim(),
  });
  const dest = new URL(redirectUri);
  dest.searchParams.set("code", code);
  const state = String(form.get("state") || "").trim();
  if (state) dest.searchParams.set("state", state);
  redirect(res, dest.toString());
}

async function handleDevOidcToken(req, res, devProvider) {
  const form = await readFormBody(req);
  const payload = devProvider.exchangeToken({
    code: String(form.get("code") || ""),
    codeVerifier: String(form.get("code_verifier") || ""),
    redirectUri: String(form.get("redirect_uri") || ""),
  });
  sendJson(res, payload.error ? 400 : 200, payload);
}

async function handleDevOidcRoute(req, res, url, registry) {
  const match = url.pathname.match(/^\/dev-oidc\/([a-z0-9_-]+)(\/.*)$/);
  if (!match) return false;
  const [, slug, subPath] = match;
  const devProvider = registry.getDevProvider(slug);
  if (!devProvider) return false;

  const key = `${req.method} ${subPath}`;
  if (key === "GET /.well-known/openid-configuration") {
    sendJson(res, 200, devProvider.discoveryDocument());
    return true;
  }
  if (key === "GET /authorize") {
    sendHtml(
      res,
      200,
      renderDevOidcConsentPage({
        providerSlug: slug,
        providerLabel: devProvider.label,
        redirectUri: url.searchParams.get("redirect_uri") || "",
        state: url.searchParams.get("state") || "",
        nonce: url.searchParams.get("nonce") || "",
        codeChallenge: url.searchParams.get("code_challenge") || "",
        loginHint: url.searchParams.get("login_hint") || "",
      }),
    );
    return true;
  }
  if (key === "POST /authorize") {
    await handleDevOidcAuthorizePost(req, res, devProvider);
    return true;
  }
  if (key === "POST /token") {
    await handleDevOidcToken(req, res, devProvider);
    return true;
  }
  if (key === "GET /userinfo") {
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const claims = devProvider.getUserinfo(token);
    sendJson(res, claims ? 200 : 401, claims || { error: "invalid_token" });
    return true;
  }
  return false;
}

async function handleLocalRegisterPost(req, res, ctx) {
  try {
    assertSameOriginPost(req, ctx.publicBaseUrl);
    const form = await readFormBody(req);
    const teamId = ctx.cfg.allowTeamSelection
      ? String(form.get("team") || ctx.cfg.defaultTeam)
      : ctx.cfg.defaultTeam;
    const user = ctx.store.registerLocalUser({
      email: String(form.get("email") || ""),
      password: String(form.get("password") || ""),
      displayName: String(form.get("name") || ""),
      teamId,
      portStart: ctx.cfg.portStart,
    });
    await issueSessionAndRedirect(res, user, ctx);
  } catch (err) {
    redirect(
      res,
      `/register?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`,
    );
  }
}

async function handleLocalLoginPost(req, res, ctx) {
  try {
    assertSameOriginPost(req, ctx.publicBaseUrl);
    const form = await readFormBody(req);
    const user = ctx.store.authenticateLocalUser({
      email: String(form.get("email") || ""),
      password: String(form.get("password") || ""),
    });
    if (!user) {
      redirect(
        res,
        `/login?error=${encodeURIComponent("邮箱或密码错误（若该账号通过第三方创建，请用对应 OIDC 登录）")}`,
      );
      return;
    }
    await issueSessionAndRedirect(res, user, ctx);
  } catch (err) {
    redirect(
      res,
      `/login?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`,
    );
  }
}

async function handleLocalAuthRoutes(req, res, url, ctx) {
  if (!ctx.cfg.allowLocalAuth) return false;
  if (req.method === "GET" && url.pathname === "/register") {
    sendHtml(
      res,
      200,
      renderRegisterPage({
        defaultTeam: ctx.cfg.defaultTeam,
        allowTeamSelection: ctx.cfg.allowTeamSelection,
        error: url.searchParams.get("error") || "",
      }),
    );
    return true;
  }
  if (req.method === "POST" && url.pathname === "/auth/local/register") {
    await handleLocalRegisterPost(req, res, ctx);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/auth/local/login") {
    await handleLocalLoginPost(req, res, ctx);
    return true;
  }
  return false;
}

async function handleOidcCallback(req, res, url, providerId, ctx) {
  const idpError = url.searchParams.get("error");
  if (idpError) {
    const desc = url.searchParams.get("error_description") || idpError;
    redirect(res, `/login?error=${encodeURIComponent(desc)}`);
    return;
  }
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  const entry =
    (providerId ? ctx.oidcRegistry.getProvider(providerId) : null) ??
    ctx.oidcRegistry.findProviderByState(state);
  if (!entry || !code || !state) {
    redirect(res, `/login?error=${encodeURIComponent("OIDC 回调无效或已过期，请重试")}`);
    return;
  }

  try {
    const result = await entry.client.exchangeCode({ code, state });
    if (result.mode === "link") {
      const active = ctx.resolveSession(req);
      if (!active || active.user.userId !== result.linkUserId) {
        redirect(res, `/login?error=${encodeURIComponent("登录态已失效，请重新登录后再绑定")}`);
        return;
      }
      ctx.store.linkIdentity(active.user.userId, {
        providerId: result.providerId,
        issuer: result.issuer,
        subject: result.subject,
        email: result.email,
        displayName: result.displayName,
      });
      redirect(res, `/account?notice=${encodeURIComponent(`已成功绑定 ${entry.label}`)}`);
      return;
    }

    const user = ctx.store.resolveOrCreateOidcUser({
      providerId: result.providerId,
      issuer: result.issuer,
      subject: result.subject,
      email: result.email,
      displayName: result.displayName,
      teamId: result.teamId,
      emailVerified: result.emailVerified,
      autoLinkVerifiedEmail: ctx.cfg.autoLinkVerifiedEmail,
      portStart: ctx.cfg.portStart,
    });
    await issueSessionAndRedirect(res, user, ctx);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const active = ctx.resolveSession(req);
    redirect(res, `${active ? "/account" : "/login"}?error=${encodeURIComponent(msg)}`);
  }
}

async function handleOidcStart(res, providerId, options, errorDest, ctx) {
  const entry = ctx.oidcRegistry.getProvider(providerId);
  if (!entry) {
    redirect(res, `${errorDest}?error=${encodeURIComponent("未配置对应的 OIDC 登录渠道")}`);
    return;
  }
  try {
    redirect(res, await entry.client.createAuthorizationUrl(options));
  } catch (err) {
    redirect(
      res,
      `${errorDest}?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`,
    );
  }
}

async function handleOidcAuthRoutes(req, res, url, ctx) {
  if (req.method === "GET" && url.pathname === "/login") {
    sendHtml(
      res,
      200,
      renderLoginPage({
        providers: ctx.oidcRegistry.listProviders(),
        allowLocalAuth: ctx.cfg.allowLocalAuth,
        error: url.searchParams.get("error") || "",
        notice: url.searchParams.get("notice") || "",
      }),
    );
    return true;
  }
  if (
    req.method === "GET" &&
    (url.pathname === "/auth/login" || url.pathname.startsWith("/auth/login/"))
  ) {
    const providerId = url.pathname.slice("/auth/login".length).replace(/^\//, "");
    const loginHint = url.searchParams.get("login_hint") || undefined;
    await handleOidcStart(res, providerId, { loginHint, mode: "login" }, "/login", ctx);
    return true;
  }
  if (req.method === "GET" && url.pathname.startsWith("/auth/link/")) {
    const active = ctx.resolveSession(req);
    if (!active) {
      redirect(res, "/login");
      return true;
    }
    const providerId = url.pathname.slice("/auth/link/".length);
    await handleOidcStart(
      res,
      providerId,
      { loginHint: active.user.email, mode: "link", linkUserId: active.user.userId },
      "/account",
      ctx,
    );
    return true;
  }
  if (
    req.method === "GET" &&
    (url.pathname === "/auth/callback" || url.pathname.startsWith("/auth/callback/"))
  ) {
    const providerId = url.pathname.slice("/auth/callback".length).replace(/^\//, "");
    await handleOidcCallback(req, res, url, providerId, ctx);
    return true;
  }
  if ((req.method === "GET" || req.method === "POST") && url.pathname === "/auth/logout") {
    const active = ctx.resolveSession(req);
    if (active) ctx.store.deleteSession(active.sid);
    redirect(res, "/login", {
      "Set-Cookie": formatSessionCookie("", {
        maxAgeSeconds: 0,
        secure: ctx.publicBaseUrl.startsWith("https://"),
      }),
      "Clear-Site-Data": CLEAR_STORAGE_HEADER,
    });
    return true;
  }
  return false;
}

async function handleAccountRoutes(req, res, url, ctx) {
  if (!url.pathname.startsWith("/account")) return false;
  const active = ctx.resolveSession(req);
  if (!active) {
    redirect(res, "/login");
    return true;
  }

  if (req.method === "GET" && url.pathname === "/account") {
    sendHtml(
      res,
      200,
      renderAccountPage({
        user: active.user,
        identities: ctx.store.listUserIdentities(active.user.userId),
        providers: ctx.oidcRegistry.listProviders(),
        error: url.searchParams.get("error") || "",
        notice: url.searchParams.get("notice") || "",
      }),
    );
    return true;
  }

  if (req.method === "POST" && url.pathname === "/account/password") {
    try {
      assertSameOriginPost(req, ctx.publicBaseUrl);
      const form = await readFormBody(req);
      ctx.store.setUserPassword(active.user.userId, String(form.get("new_password") || ""), {
        currentPassword: String(form.get("current_password") || ""),
      });
      redirect(res, `/account?notice=${encodeURIComponent("登录密码已保存")}`);
    } catch (err) {
      redirect(
        res,
        `/account?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`,
      );
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/account/unlink") {
    try {
      assertSameOriginPost(req, ctx.publicBaseUrl);
      const form = await readFormBody(req);
      ctx.store.unlinkIdentity(active.user.userId, String(form.get("identity_id") || ""));
      redirect(res, `/account?notice=${encodeURIComponent("已解除该外部身份绑定")}`);
    } catch (err) {
      redirect(
        res,
        `/account?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`,
      );
    }
    return true;
  }

  return false;
}

async function handleGatewayApiRoutes(req, res, url, ctx) {
  if (req.method === "GET" && url.pathname === "/api/gateway/health") {
    sendJson(res, 200, {
      status: "ok",
      mode: ctx.cfg.devOidcEnabled ? "dev-oidc" : "external-oidc",
      localAuthEnabled: ctx.cfg.allowLocalAuth,
      providers: ctx.oidcRegistry.listProviders().map((p) => p.id),
      publicBaseUrl: ctx.publicBaseUrl,
      users: ctx.store.listUsers().length,
    });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/api/gateway/me") {
    const active = ctx.resolveSession(req);
    if (!active) {
      sendJson(res, 401, { authenticated: false });
      return true;
    }
    const { user } = active;
    sendJson(res, 200, {
      authenticated: true,
      user: {
        userId: user.userId,
        slug: user.slug,
        email: user.email,
        displayName: user.displayName,
        hasPassword: user.hasPassword,
        teamId: user.teamId,
        containerName: user.containerName,
      },
      identities: ctx.store.listUserIdentities(user.userId),
    });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/api/gateway/provision") {
    const active = ctx.resolveSession(req);
    if (!active) {
      sendJson(res, 401, { ready: false, error: "Authentication required" });
      return true;
    }
    try {
      const target = await ctx.driver.ensureUserContainer(active.user);
      sendJson(res, 200, { ready: true, containerName: target.containerName });
    } catch (err) {
      sendJson(res, 503, { ready: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  if (req.method === "GET" && url.pathname === "/provisioning") {
    const active = ctx.resolveSession(req);
    if (!active) {
      redirect(res, "/login");
      return true;
    }
    sendHtml(res, 200, renderProvisioningPage(active.user));
    return true;
  }
  if (req.method === "GET" && url.pathname === "/auth/reset-client") {
    const active = ctx.resolveSession(req);
    if (!active) {
      redirect(res, "/login");
      return true;
    }
    sendHtml(res, 200, renderClientResetPage(active.user), {
      "Clear-Site-Data": CLEAR_STORAGE_HEADER,
    });
    return true;
  }
  return false;
}

async function handleAuthenticatedProxy(req, res, url, ctx) {
  const active = ctx.resolveSession(req);
  if (!active) {
    if (url.pathname.startsWith("/api/") || req.method !== "GET") {
      sendJson(res, 401, { error: "Authentication required" });
    } else {
      redirect(res, "/login");
    }
    return;
  }

  const accept = String(req.headers.accept || "");
  if (req.method === "GET" && accept.includes("text/html")) {
    const containerState = await ctx.driver.inspectState(active.user.containerName);
    if (containerState !== "running") {
      redirect(res, "/provisioning");
      return;
    }
  }

  try {
    const target = await ctx.driver.ensureUserContainer(active.user);
    const sessionKey = formatClientSessionKey(active.user);
    proxyHttpToContainer(req, res, target, {
      headInjectScript: renderClientStorageGuardScript(sessionKey),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, 502, { error: `Failed to connect to user container: ${message}` });
  }
}

export function createGatewayServer(options = {}) {
  const cfg = resolveGatewayConfig(options);
  const store = options.store ?? new GatewayStore(cfg.dbPath);
  const driver = createDriver(options, cfg);

  const ctx = {
    cfg,
    store,
    driver,
    publicBaseUrl: cfg.publicBaseUrl,
    oidcRegistry: null,
    resolveSession(req) {
      const cookies = parseCookies(req.headers.cookie);
      const sid = verifySignedSessionCookie(cookies.get(SESSION_COOKIE_NAME), cfg.sessionSecret);
      if (!sid) return null;
      const user = store.getSessionUser(sid);
      return user ? { sid, user } : null;
    },
  };

  function ensureOidc(resolvedUrl) {
    if (!ctx.publicBaseUrl && resolvedUrl) {
      ctx.publicBaseUrl = resolvedUrl.replace(/\/+$/, "");
      if (driver && typeof driver === "object" && "publicBaseUrl" in driver) {
        driver.publicBaseUrl = ctx.publicBaseUrl;
      }
    }
    if (ctx.oidcRegistry) return;
    ctx.oidcRegistry = buildOidcRegistry(cfg, ctx.publicBaseUrl || `http://localhost:${cfg.port}`);
  }

  async function dispatch(req, res) {
    ensureOidc();
    const hostHeader = String(req.headers.host || "");
    const accept = String(req.headers.accept || "");
    if (
      req.method === "GET" &&
      accept.includes("text/html") &&
      hostHeader.startsWith("127.0.0.1:") &&
      ctx.publicBaseUrl.startsWith("http://localhost:")
    ) {
      redirect(res, `${ctx.publicBaseUrl}${req.url || "/"}`);
      return;
    }
    const url = new URL(req.url || "/", ctx.publicBaseUrl || "http://localhost");
    if (await handleGatewayApiRoutes(req, res, url, ctx)) return;
    if (cfg.devOidcEnabled && url.pathname.startsWith("/dev-oidc/")) {
      if (await handleDevOidcRoute(req, res, url, ctx.oidcRegistry)) return;
    }
    if (await handleLocalAuthRoutes(req, res, url, ctx)) return;
    if (await handleOidcAuthRoutes(req, res, url, ctx)) return;
    if (await handleAccountRoutes(req, res, url, ctx)) return;
    await handleAuthenticatedProxy(req, res, url, ctx);
  }

  const server = http.createServer((req, res) => {
    void dispatch(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      } else {
        res.end();
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const active = ctx.resolveSession(req);
    if (!active) {
      socket.write(
        "HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nAuthentication required",
      );
      socket.destroy();
      return;
    }
    void driver
      .ensureUserContainer(active.user)
      .then((target) => {
        proxyWsToContainer(req, socket, head, target);
        return undefined;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        socket.write(
          `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${msg}`,
        );
        socket.destroy();
      });
  });

  return {
    server,
    store,
    driver,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(cfg.port, cfg.host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : cfg.port;
      const canonicalHost = cfg.host === "127.0.0.1" ? "localhost" : cfg.host;
      ensureOidc(ctx.publicBaseUrl || `http://${canonicalHost}:${boundPort}`);
      return { host: cfg.host, port: boundPort, publicBaseUrl: ctx.publicBaseUrl };
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const gateway = createGatewayServer();
  const info = await gateway.listen();
  console.log(
    `[pony-gateway] listening on ${info.publicBaseUrl} (mode=${process.env.PONY_OIDC_ISSUER || process.env.PONY_OIDC_PROVIDERS_JSON ? "external-oidc" : "dev-oidc"})`,
  );
  const shutdown = async () => {
    await gateway.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
