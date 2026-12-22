import { Router } from "express";
import { createHash, randomBytes, randomUUID } from "crypto";
import bcrypt from "bcrypt";
import {
  getOAuthClient,
  registerOAuthClient,
  getOAuthClientWithSecret,
  saveOAuthCode,
  consumeOAuthCode,
  saveOAuthTokens,
  getTokenRecord,
  getTokenByRefresh,
  consumeRefreshToken,
  getAnyListCredentials,
} from "../db.js";
import { loginWithPassword, registerWithPassword } from "./providers/password.js";
import { loginWithGoogle, isGoogleEnabled } from "./providers/google.js";
import { isRedirectUriAllowed } from "../security.js";

function renderLogin(res, error = "") {
  res.render("login", {
    error,
    googleEnabled: isGoogleEnabled(),
    googleClientId: process.env.GOOGLE_CLIENT_ID || "",
  });
}

const router = Router();

// BASE_URL is optional: if not set, derive from the incoming request so the
// server works behind any proxy (including a Cloudflare quick tunnel) without
// needing to know its public URL at startup.
function baseUrl(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL;
  if (req) return `${req.protocol}://${req.get("host")}${req.baseUrl || ""}`;
  return "http://localhost:3000";
}

// Path part of BASE_URL ("/anylist" for https://example.com/anylist), so that
// redirects and form actions work behind a proxy that serves this app under a
// subpath and strips it. Empty when BASE_URL is unset or has no path.
export function basePath() {
  if (!process.env.BASE_URL) return "";
  return new URL(process.env.BASE_URL).pathname.replace(/\/+$/, "");
}

// ── OAuth AS Metadata (RFC 8414) ──────────────────────────────────────────────

router.get("/.well-known/oauth-authorization-server", (req, res) => {
  const base = baseUrl(req);
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    scopes_supported: ["mcp"],
  });
});

// MCP protected resource metadata (RFC 9728)
// Handle both /.well-known/oauth-protected-resource and /.well-known/oauth-protected-resource/<path>
// so that HA (which appends the resource path per RFC 9728) gets the right resource URL.
router.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/*path"], (req, res) => {
  const base = baseUrl(req);
  const suffix = req.params.path ? `/${req.params.path}` : "";
  res.json({
    resource: `${base}${suffix}`,
    authorization_servers: [base],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp"],
  });
});

// ── Dynamic Client Registration (RFC 7591) ────────────────────────────────────
// Home ASsistent expects /register, but Claude expects /oauth/register, so we support both.
router.post(["/oauth/register", "/register"], (req, res) => {
  const { redirect_uris, client_name, scope } = req.body || {};
  const clientId = randomUUID();
  const redirectUri = Array.isArray(redirect_uris) ? redirect_uris[0] : redirect_uris || null;
  registerOAuthClient({ clientId, redirectUri });
  // Public client: omit client_secret entirely (RFC 7591 §3.2.1). A null value
  // makes strict DCR clients such as ChatGPT reject the registration.
  res.status(201).json({
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris: redirectUri ? [redirectUri] : [],
    client_name: client_name || "MCP Client",
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: scope || "mcp",
  });
});

// ── Authorization Endpoint ────────────────────────────────────────────────────
// Home ASsistent expects /authorize, but Claude expects /oauth/authorize, so we support both.

router.get(["/oauth/authorize", "/authorize"], (req, res) => {
  const { client_id, redirect_uri, state, code_challenge, code_challenge_method, scope } = req.query;

  if (!client_id) {
    return res.status(400).send("Missing required parameter: client_id");
  }
  if (!isRedirectUriAllowed(redirect_uri)) {
    console.log(`[oauth] ANOMALOUS authorize with disallowed redirect_uri=${redirect_uri} ip=${req.ip}`);
    return res.status(400).send("redirect_uri is not allowed. Add its host to ALLOWED_REDIRECT_HOSTS.");
  }

  // Confidential clients (those with a client_secret) don't use PKCE
  const clientRecord = getOAuthClientWithSecret(client_id);
  const isConfidential = !!(clientRecord && clientRecord.client_secret_hash);
  if (!isConfidential && !code_challenge) {
    return res.status(400).send("Missing required parameter: code_challenge");
  }

  // Store OAuth params in session
  req.session.oauthParams = { client_id, redirect_uri, state, code_challenge, code_challenge_method, scope };

  // If the user already has an active session, skip the login step
  if (req.session.userId) {
    const hasCreds = !!getAnyListCredentials(req.session.userId);
    return res.redirect(`${basePath()}${hasCreds ? "/oauth/consent" : "/setup"}`);
  }

  res.redirect(`${basePath()}/login`);
});

// ── Token Endpoint ────────────────────────────────────────────────────────────

router.post(["/oauth/token", "/token"], async (req, res) => {
  res.set("Cache-Control", "no-store"); // RFC 6749 §5.1: responses carry tokens
  const body = req.body || {};
  const { grant_type, client_id } = body;
  const bodyKeys = Object.keys(body);
  console.log(`[oauth] token request grant_type=${grant_type} client_id=${client_id ? String(client_id).slice(0, 8) + "…" : "none"} fields=${bodyKeys.join(",")}`);

  if (grant_type === "authorization_code") {
    return handleAuthCodeGrant(req, res);
  }
  if (grant_type === "refresh_token") {
    return handleRefreshGrant(req, res);
  }
  if (grant_type === "client_credentials") {
    return handleClientCredentialsGrant(req, res);
  }
  console.log(`[oauth] ANOMALOUS token request: unknown grant_type=${grant_type} ip=${req.ip} fields=${bodyKeys.join(",")}`);
  return res.status(400).json({ error: "unsupported_grant_type" });
});

async function handleAuthCodeGrant(req, res) {
  const { code, redirect_uri, code_verifier, client_id, client_secret } = req.body;

  if (!code) {
    return res.status(400).json({ error: "invalid_request", error_description: "Missing code" });
  }

  const codeRow = consumeOAuthCode(code);
  if (!codeRow) {
    return res.status(400).json({ error: "invalid_grant", error_description: "Code invalid or expired" });
  }
  // RFC 6749 §4.1.3: the code is only good for the client and redirect_uri it was issued to.
  if ((client_id && client_id !== codeRow.client_id) || (redirect_uri && redirect_uri !== codeRow.redirect_uri)) {
    return res.status(400).json({ error: "invalid_grant", error_description: "Code was issued to another client or redirect_uri" });
  }

  // A code issued with a PKCE challenge needs its verifier, and a verifier for
  // a code issued without one is refused (RFC 9700 §4.8.2: PKCE downgrade).
  if (codeRow.code_challenge || code_verifier !== undefined) {
    const verifierHash = typeof code_verifier !== "string" ? null
      : codeRow.challenge_method === "S256"
        ? createHash("sha256").update(code_verifier).digest("base64url")
        : code_verifier; // plain (discouraged)
    if (!codeRow.code_challenge || verifierHash !== codeRow.code_challenge) {
      return res.status(400).json({ error: "invalid_grant", error_description: "PKCE verification failed" });
    }
  }
  // A confidential client must authenticate with its client_id and client_secret.
  const client = getOAuthClientWithSecret(codeRow.client_id);
  if (client?.client_secret_hash) {
    const authenticated = client_id && typeof client_secret === "string" && client_secret &&
      await bcrypt.compare(client_secret, client.client_secret_hash);
    if (!authenticated) return res.status(401).json({ error: "invalid_client" });
  } else if (!codeRow.code_challenge) {
    return res.status(400).json({ error: "invalid_request", error_description: "Missing code_verifier or client credentials" });
  }

  const accessToken = randomBytes(32).toString("hex");
  const refreshToken = randomBytes(32).toString("hex");
  saveOAuthTokens({
    accessToken,
    refreshToken,
    userId: codeRow.user_id,
    clientId: codeRow.client_id,
    scope: codeRow.scope,
  });

  res.json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: refreshToken,
    scope: codeRow.scope || "mcp",
  });
}

async function handleRefreshGrant(req, res) {
  const { refresh_token, client_id, client_secret } = req.body;
  if (!refresh_token) {
    return res.status(400).json({ error: "invalid_request" });
  }
  const tokenRow = getTokenByRefresh(refresh_token);
  if (!tokenRow || tokenRow.refresh_expires_at < Math.floor(Date.now() / 1000)) {
    return res.status(400).json({ error: "invalid_grant", error_description: "Refresh token invalid or expired" });
  }
  // RFC 6749 §6: the refresh token is bound to its client, and a confidential
  // client must authenticate with its client_id and client_secret.
  if (client_id && client_id !== tokenRow.client_id) {
    return res.status(400).json({ error: "invalid_grant", error_description: "Refresh token was issued to another client" });
  }
  const client = getOAuthClientWithSecret(tokenRow.client_id);
  if (client?.client_secret_hash) {
    const authenticated = client_id && typeof client_secret === "string" && client_secret &&
      await bcrypt.compare(client_secret, client.client_secret_hash);
    if (!authenticated) return res.status(401).json({ error: "invalid_client" });
  }

  // Checked again after the await: overlapping requests can both get here,
  // and the token can expire meanwhile. Only one unexpired consume succeeds.
  if (!consumeRefreshToken(refresh_token)) {
    return res.status(400).json({ error: "invalid_grant", error_description: "Refresh token invalid or expired" });
  }

  const accessToken = randomBytes(32).toString("hex");
  const newRefreshToken = randomBytes(32).toString("hex");
  saveOAuthTokens({
    accessToken,
    refreshToken: newRefreshToken,
    userId: tokenRow.user_id,
    clientId: tokenRow.client_id,
    scope: tokenRow.scope,
  });

  res.json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: newRefreshToken,
    scope: tokenRow.scope || "mcp",
  });
}

async function handleClientCredentialsGrant(req, res) {
  const { client_id, client_secret } = req.body;

  if (typeof client_id !== "string" || !client_id || typeof client_secret !== "string" || !client_secret) {
    console.log(`[oauth] client_credentials missing fields: client_id=${!!client_id} client_secret=${!!client_secret}`);
    return res.status(400).json({ error: "invalid_request", error_description: "Missing client_id or client_secret" });
  }

  const client = getOAuthClientWithSecret(client_id);
  if (!client || !client.client_secret_hash) {
    console.log(`[oauth] client_credentials client not found or not confidential: client_id=${client_id.slice(0, 8)}…`);
    return res.status(401).json({ error: "invalid_client" });
  }

  const valid = await bcrypt.compare(client_secret, client.client_secret_hash);
  if (!valid) {
    console.log(`[oauth] client_credentials secret mismatch: client_id=${client_id.slice(0, 8)}…`);
    return res.status(401).json({ error: "invalid_client" });
  }

  const accessToken = randomBytes(32).toString("hex");
  const refreshToken = randomBytes(32).toString("hex");
  saveOAuthTokens({
    accessToken,
    refreshToken,
    userId: client.user_id,
    clientId: client_id,
    scope: "mcp",
  });

  console.log(`[oauth] client_credentials token issued for client_id=${client_id.slice(0, 8)}… user_id=${client.user_id}`);
  res.json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 3600,
    scope: "mcp",
  });
}

// ── Login / Registration form handlers ───────────────────────────────────────

router.post("/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  console.log(`[auth] login attempt: ${email}`);
  if (!email || !password) {
    return renderLogin(res, "Email and password are required.");
  }
  try {
    const user = await loginWithPassword(email, password);
    console.log(`[auth] login success: ${email} (${user.id})`);
    return completeAuth(req, res, user);
  } catch (err) {
    console.log(`[auth] login failed: ${email} — ${err.message}`);
    return renderLogin(res, err.message);
  }
});

router.post("/auth/register", async (req, res) => {
  const { email, password } = req.body || {};
  console.log(`[auth] register attempt: ${email}`);
  if (!email || !password) {
    return renderLogin(res, "Email and password are required.");
  }
  try {
    const user = await registerWithPassword(email, password);
    console.log(`[auth] register success: ${email} (${user.id})`);
    return completeAuth(req, res, user);
  } catch (err) {
    console.log(`[auth] register failed: ${email} — ${err.message}`);
    return renderLogin(res, err.message);
  }
});

router.post("/auth/google", async (req, res) => {
  const { credential } = req.body || {};
  try {
    const user = await loginWithGoogle(credential);
    return completeAuth(req, res, user);
  } catch (err) {
    console.log(`[auth] google failed — ${err.message}`);
    return renderLogin(res, err.message);
  }
});

/**
 * After successful authentication, check if the user has AnyList credentials.
 * If yes: issue OAuth code and redirect back to the client.
 * If no: redirect to /setup to collect them first.
 */
function completeAuth(req, res, user) {
  req.session.userId = user.id;
  const oauth = req.session.oauthParams;
  const hasCreds = !!getAnyListCredentials(user.id);
  console.log(`[auth] completeAuth user:${user.id} oauthPending:${!!oauth} hasCreds:${hasCreds}`);

  if (!oauth) {
    return res.redirect(`${basePath()}/setup`);
  }

  if (!hasCreds) {
    return res.redirect(`${basePath()}/setup`);
  }

  return issueCodeAndRedirect(req, res, user.id, oauth);
}

/**
 * OAuth consent page — shown after AnyList setup if an OAuth flow is pending.
 */
router.get("/oauth/consent", (req, res) => {
  if (!req.session.userId || !req.session.oauthParams) {
    return res.redirect(`${basePath()}/login`);
  }
  // Render consent view
  res.render("consent", {
    clientId: req.session.oauthParams.client_id,
    scope: req.session.oauthParams.scope || "mcp",
  });
});

router.post("/oauth/consent", (req, res) => {
  const { approve } = req.body || {};
  const oauth = req.session.oauthParams;
  const userId = req.session.userId;

  if (!userId || !oauth) return res.redirect(`${basePath()}/login`);

  if (approve !== "yes") {
    const redirectUri = oauth.redirect_uri;
    const state = oauth.state;
    const url = new URL(redirectUri);
    url.searchParams.set("error", "access_denied");
    if (state) url.searchParams.set("state", state);
    return res.redirect(url.toString());
  }

  return issueCodeAndRedirect(req, res, userId, oauth);
});

function issueCodeAndRedirect(req, res, userId, oauth) {
  const code = randomBytes(16).toString("hex");
  saveOAuthCode({
    code,
    clientId: oauth.client_id,
    userId,
    redirectUri: oauth.redirect_uri,
    codeChallenge: oauth.code_challenge,
    challengeMethod: oauth.code_challenge_method || "S256",
    scope: oauth.scope,
  });
  delete req.session.oauthParams;

  const url = new URL(oauth.redirect_uri);
  url.searchParams.set("code", code);
  if (oauth.state) url.searchParams.set("state", oauth.state);
  res.redirect(url.toString());
}

// ── Bearer token validation middleware ────────────────────────────────────────

/**
 * Express middleware that validates Bearer tokens on the /mcp endpoint.
 * Sets req.userId on success; sends 401 on failure.
 */
export function requireBearerToken(req, res, next) {
  const auth = req.headers["authorization"] || "";
  if (!auth.startsWith("Bearer ")) {
    console.log(`[oauth] ANOMALOUS bearer missing/wrong auth header: method=${req.method} path=${req.path} auth=${auth ? "non-bearer" : "none"} ip=${req.ip}`);
    res.setHeader("WWW-Authenticate", `Bearer realm="${baseUrl(req)}", resource_metadata="${baseUrl(req)}/.well-known/oauth-protected-resource"`);
    return res.status(401).json({ error: "unauthorized" });
  }
  const token = auth.slice(7);
  const record = getTokenRecord(token);
  if (!record) {
    console.log(`[oauth] ANOMALOUS unknown bearer token ip=${req.ip}`);
    res.setHeader("WWW-Authenticate", `Bearer realm="${baseUrl(req)}", error="invalid_token"`);
    return res.status(401).json({ error: "invalid_token" });
  }
  if (record.expires_at < Math.floor(Date.now() / 1000)) {
    console.log(`[oauth] ANOMALOUS expired bearer token user_id=${record.user_id} ip=${req.ip}`);
    res.setHeader("WWW-Authenticate", `Bearer realm="${baseUrl(req)}", error="invalid_token"`);
    return res.status(401).json({ error: "invalid_token" });
  }
  req.userId = record.user_id;
  next();
}

export default router;
