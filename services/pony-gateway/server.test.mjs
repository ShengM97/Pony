import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { createGatewayServer } from "./server.mjs";

function extractCookie(res) {
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

async function performDevOidcFlow(
  baseUrl,
  { startPath, cookie = "", sub, name, email, team = "default-team" },
) {
  const startRes = await fetch(`${baseUrl}${startPath}`, {
    headers: cookie ? { Cookie: cookie } : {},
    redirect: "manual",
  });
  assert.equal(startRes.status, 302);
  const authorizeUrl = new URL(startRes.headers.get("location"), baseUrl);
  assert.ok(authorizeUrl.pathname.startsWith("/dev-oidc/"));
  assert.equal(authorizeUrl.searchParams.get("code_challenge_method"), "S256");

  const approveBody = new URLSearchParams({
    sub,
    name,
    email,
    team,
    redirect_uri: authorizeUrl.searchParams.get("redirect_uri") || "",
    state: authorizeUrl.searchParams.get("state") || "",
    nonce: authorizeUrl.searchParams.get("nonce") || "",
    code_challenge: authorizeUrl.searchParams.get("code_challenge") || "",
  });
  const approveRes = await fetch(authorizeUrl.origin + authorizeUrl.pathname, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: approveBody.toString(),
    redirect: "manual",
  });
  assert.equal(approveRes.status, 302);
  const callbackUrl = approveRes.headers.get("location");
  assert.ok(callbackUrl.includes("/auth/callback/"));

  const cbRes = await fetch(callbackUrl, {
    headers: cookie ? { Cookie: cookie } : {},
    redirect: "manual",
  });
  assert.equal(cbRes.status, 302);
  return {
    cookie: extractCookie(cbRes) || cookie,
    location: cbRes.headers.get("location") || "",
  };
}

describe("Pony internal account + multi-OIDC identity linking gateway", () => {
  let mockUpstream;
  let mockUpstreamPort;
  let gateway;
  let baseUrl;
  const provisionedUsers = new Map();

  before(async () => {
    mockUpstream = http.createServer((req, res) => {
      if (req.url === "/spa-test") {
        const html = "<!doctype html><html><head><title>Pony</title></head><body>ok</body></html>";
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(Buffer.byteLength(html, "utf8")),
        });
        res.end(html);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          path: req.url,
          authorization: req.headers.authorization || "",
          cookie: req.headers.cookie || "",
        }),
      );
    });
    await new Promise((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
    mockUpstreamPort = mockUpstream.address().port;

    const fakeDriver = {
      async inspectState(containerName) {
        return provisionedUsers.has(containerName) ? "running" : null;
      },
      async ensureUserContainer(user) {
        provisionedUsers.set(user.containerName, user);
        return {
          host: "127.0.0.1",
          port: mockUpstreamPort,
          containerName: user.containerName,
          daemonPassword: user.daemonPassword,
        };
      },
    };

    gateway = createGatewayServer({
      host: "127.0.0.1",
      port: 0,
      dataDir: ":memory:",
      devOidc: true,
      driver: fakeDriver,
      portStart: 27800,
    });
    const info = await gateway.listen();
    baseUrl = info.publicBaseUrl;
  });

  after(async () => {
    await gateway.close();
    await new Promise((resolve) => mockUpstream.close(resolve));
  });

  it("redirects unauthenticated visitors to /login and rejects tampered cookies", async () => {
    const rootRes = await fetch(`${baseUrl}/`, { redirect: "manual" });
    assert.equal(rootRes.status, 302);
    assert.equal(rootRes.headers.get("location"), "/login");

    const meRes = await fetch(`${baseUrl}/api/gateway/me`, {
      headers: { Cookie: "pony_session=fake.tampered" },
    });
    assert.equal(meRes.status, 401);
  });

  it("registers local account, blocks unlinked OIDC hijack, links Google, and logs into the SAME internal user & container", async () => {
    // 1. Local registration with email + password
    const regRes = await fetch(`${baseUrl}/auth/local/register`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        name: "Alice",
        email: "alice@pony.local",
        password: "AliceStrongPassword123",
        team: "acme-team",
      }).toString(),
      redirect: "manual",
    });
    assert.equal(regRes.status, 302);
    assert.equal(regRes.headers.get("location"), "/provisioning");
    const aliceCookie = extractCookie(regRes);
    assert.ok(aliceCookie.startsWith("pony_session="));

    await fetch(`${baseUrl}/api/gateway/provision`, {
      method: "POST",
      headers: { Cookie: aliceCookie },
    });
    const meBeforeLink = await (
      await fetch(`${baseUrl}/api/gateway/me`, { headers: { Cookie: aliceCookie } })
    ).json();
    assert.equal(meBeforeLink.user.hasPassword, true);
    assert.equal(meBeforeLink.identities.length, 0);

    // 2. Unlinked Google login with Alice's email must NOT silently hijack local account
    const hijackAttempt = await performDevOidcFlow(baseUrl, {
      startPath: "/auth/login/dev-google",
      sub: "google_alice_001",
      name: "Alice",
      email: "alice@pony.local",
      team: "acme-team",
    });
    assert.ok(hijackAttempt.location.startsWith("/login?error="));

    // 3. Authenticated Alice explicitly links dev-google on /auth/link/dev-google
    const linkRes = await performDevOidcFlow(baseUrl, {
      startPath: "/auth/link/dev-google",
      cookie: aliceCookie,
      sub: "google_alice_001",
      name: "Alice",
      email: "alice@pony.local",
      team: "acme-team",
    });
    assert.ok(linkRes.location.startsWith("/account?notice="));

    const meAfterLink = await (
      await fetch(`${baseUrl}/api/gateway/me`, { headers: { Cookie: aliceCookie } })
    ).json();
    assert.equal(meAfterLink.identities.length, 1);
    assert.equal(meAfterLink.identities[0].providerId, "dev-google");

    // 4. Logout then sign back in via dev-google -> lands in EXACT SAME internal userId & container!
    await fetch(`${baseUrl}/auth/logout`, {
      headers: { Cookie: aliceCookie },
      redirect: "manual",
    });
    const oidcRelogin = await performDevOidcFlow(baseUrl, {
      startPath: "/auth/login/dev-google",
      sub: "google_alice_001",
      name: "Alice",
      email: "alice@pony.local",
      team: "acme-team",
    });
    assert.equal(oidcRelogin.location, "/");

    const meAfterRelogin = await (
      await fetch(`${baseUrl}/api/gateway/me`, { headers: { Cookie: oidcRelogin.cookie } })
    ).json();
    assert.equal(meAfterRelogin.user.userId, meBeforeLink.user.userId);
    assert.equal(meAfterRelogin.user.containerName, meBeforeLink.user.containerName);

    // 5. Proxy injects per-user Bearer token and strips gateway cookies
    const proxied = await (
      await fetch(`${baseUrl}/api/health`, { headers: { Cookie: oidcRelogin.cookie } })
    ).json();
    const record = provisionedUsers.get(meBeforeLink.user.containerName);
    assert.equal(proxied.authorization, `Bearer ${record.daemonPassword}`);
    assert.equal(proxied.cookie, "");
  });

  it("auto-creates passwordless internal user on first OIDC login, enforces lockout guard, then enables password login & unlink", async () => {
    // 1. Brand-new Bob signs in directly with dev-feishu -> creates internal user with password_hash=NULL
    const bobLogin = await performDevOidcFlow(baseUrl, {
      startPath: "/auth/login/dev-feishu",
      sub: "feishu_bob_001",
      name: "Bob",
      email: "bob@pony.local",
      team: "acme-team",
    });
    assert.equal(bobLogin.location, "/provisioning");
    await fetch(`${baseUrl}/api/gateway/provision`, {
      method: "POST",
      headers: { Cookie: bobLogin.cookie },
    });

    const bobMe = await (
      await fetch(`${baseUrl}/api/gateway/me`, { headers: { Cookie: bobLogin.cookie } })
    ).json();
    assert.equal(bobMe.user.hasPassword, false);
    assert.equal(bobMe.identities.length, 1);
    const feishuIdentityId = bobMe.identities[0].id;

    // 2. Lockout guard: cannot unlink sole external identity while password is not set
    const blockedUnlink = await fetch(`${baseUrl}/account/unlink`, {
      method: "POST",
      headers: {
        Cookie: bobLogin.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ identity_id: feishuIdentityId }).toString(),
      redirect: "manual",
    });
    assert.equal(blockedUnlink.status, 302);
    assert.ok(blockedUnlink.headers.get("location").startsWith("/account?error="));

    // 3. Bob sets a local password on /account/password
    const setPwdRes = await fetch(`${baseUrl}/account/password`, {
      method: "POST",
      headers: {
        Cookie: bobLogin.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ new_password: "BobNewPassword456" }).toString(),
      redirect: "manual",
    });
    assert.equal(setPwdRes.status, 302);
    assert.ok(setPwdRes.headers.get("location").startsWith("/account?notice="));

    // 4. Now unlinking Feishu succeeds because Bob has a local password!
    const okUnlink = await fetch(`${baseUrl}/account/unlink`, {
      method: "POST",
      headers: {
        Cookie: bobLogin.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ identity_id: feishuIdentityId }).toString(),
      redirect: "manual",
    });
    assert.equal(okUnlink.status, 302);
    assert.ok(okUnlink.headers.get("location").startsWith("/account?notice="));

    // 5. Logout and sign back in with Bob's newly set local password -> EXACT SAME internal user & container!
    await fetch(`${baseUrl}/auth/logout`, {
      headers: { Cookie: bobLogin.cookie },
      redirect: "manual",
    });
    const localLogin = await fetch(`${baseUrl}/auth/local/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        email: "bob@pony.local",
        password: "BobNewPassword456",
      }).toString(),
      redirect: "manual",
    });
    assert.equal(localLogin.status, 302);
    assert.equal(localLogin.headers.get("location"), "/");
    const bobNewCookie = extractCookie(localLogin);

    const bobMeAfter = await (
      await fetch(`${baseUrl}/api/gateway/me`, { headers: { Cookie: bobNewCookie } })
    ).json();
    assert.equal(bobMeAfter.user.userId, bobMe.user.userId);
    assert.equal(bobMeAfter.user.containerName, bobMe.user.containerName);
    assert.equal(bobMeAfter.user.hasPassword, true);
    assert.equal(bobMeAfter.identities.length, 0);
  });

  it("isolates same-origin browser storage across logout, account creation, and account switches", async () => {
    // 1. Registration emits Clear-Site-Data: "storage" and /provisioning includes cleanup for this user's session key
    const regRes = await fetch(`${baseUrl}/auth/local/register`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        name: "Carol",
        email: "carol@pony.local",
        password: "CarolStrongPassword789",
        team: "acme-team",
      }).toString(),
      redirect: "manual",
    });
    assert.equal(regRes.status, 302);
    assert.equal(regRes.headers.get("location"), "/provisioning");
    assert.equal(regRes.headers.get("clear-site-data"), '"storage"');
    const carolCookie = extractCookie(regRes);

    const carolMe = await (
      await fetch(`${baseUrl}/api/gateway/me`, { headers: { Cookie: carolCookie } })
    ).json();
    const carolSessionKey = `${carolMe.user.userId}:${carolMe.user.containerName}`;

    const provRes = await fetch(`${baseUrl}/provisioning`, { headers: { Cookie: carolCookie } });
    assert.equal(provRes.status, 200);
    const provHtml = await provRes.text();
    assert.ok(provHtml.includes("resetPonyClientStorage"));
    assert.ok(provHtml.includes("paseo-replica-row-store"));
    assert.ok(provHtml.includes(carolSessionKey));

    await fetch(`${baseUrl}/api/gateway/provision`, {
      method: "POST",
      headers: { Cookie: carolCookie },
    });

    // 2. Proxied HTML responses receive the synchronous <head> session-key guard; JSON responses are untouched
    const htmlRes = await fetch(`${baseUrl}/spa-test`, {
      headers: { Cookie: carolCookie, Accept: "text/html" },
    });
    assert.equal(htmlRes.status, 200);
    assert.ok((htmlRes.headers.get("cache-control") || "").includes("no-store"));
    const htmlBody = await htmlRes.text();
    assert.equal(
      Number(htmlRes.headers.get("content-length")),
      Buffer.byteLength(htmlBody, "utf8"),
    );
    const headIdx = htmlBody.indexOf("<head>");
    const guardIdx = htmlBody.indexOf("pony:active-session-key");
    const titleIdx = htmlBody.indexOf("<title>");
    assert.ok(headIdx >= 0 && guardIdx > headIdx && guardIdx < titleIdx);
    assert.ok(htmlBody.includes(carolSessionKey));
    assert.ok(htmlBody.includes("/auth/reset-client"));

    const jsonRes = await fetch(`${baseUrl}/api/health`, { headers: { Cookie: carolCookie } });
    const jsonText = await jsonRes.text();
    assert.ok(!jsonText.includes("pony:active-session-key"));

    // 3. /auth/reset-client requires auth, clears storage, deletes Paseo IndexedDBs, and sets the current session key
    const unauthReset = await fetch(`${baseUrl}/auth/reset-client`, { redirect: "manual" });
    assert.equal(unauthReset.status, 302);
    assert.equal(unauthReset.headers.get("location"), "/login");

    const authReset = await fetch(`${baseUrl}/auth/reset-client`, {
      headers: { Cookie: carolCookie },
    });
    assert.equal(authReset.status, 200);
    assert.equal(authReset.headers.get("clear-site-data"), '"storage"');
    const resetHtml = await authReset.text();
    assert.ok(resetHtml.includes(carolSessionKey));
    assert.ok(resetHtml.includes("paseo-plugin-client-bundles"));
    assert.ok(resetHtml.includes("window.location.replace('/')"));

    // 4. Logout emits Clear-Site-Data: "storage", and re-login into an already-running container also emits it
    const logoutRes = await fetch(`${baseUrl}/auth/logout`, {
      headers: { Cookie: carolCookie },
      redirect: "manual",
    });
    assert.equal(logoutRes.status, 302);
    assert.equal(logoutRes.headers.get("clear-site-data"), '"storage"');

    const reloginRes = await fetch(`${baseUrl}/auth/local/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        email: "carol@pony.local",
        password: "CarolStrongPassword789",
      }).toString(),
      redirect: "manual",
    });
    assert.equal(reloginRes.status, 302);
    assert.equal(reloginRes.headers.get("location"), "/");
    assert.equal(reloginRes.headers.get("clear-site-data"), '"storage"');
  });
});
