import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import bcrypt from "bcrypt";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Runs the real HTTP server. Nothing here reaches AnyList: these routes are
// the server's own login and OAuth pages.
describe("HTTP server pages", () => {
  let child;
  let baseUrl;
  let cookie;
  let output = "";
  let dir;

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "anylist-mcp-http-"));
    writeFileSync(path.join(dir, "allowed-emails.txt"), "a@example.com\n");
    const port = await new Promise((resolve) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
      });
    });
    child = spawn(process.execPath, [fileURLToPath(new URL("../src/http/index.js", import.meta.url))], {
      cwd: dir, // no .env from the repo
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        PORT: String(port),
        DATA_DIR: dir,
        ALLOWED_EMAILS_FILE: path.join(dir, "allowed-emails.txt"),
        SERVER_SECRET_KEY: "00".repeat(32),
        SESSION_SECRET: "test",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (data) => {
        output += data;
        if (data.toString().includes("listening")) resolve();
      });
      child.on("exit", (code) => reject(new Error(`server exited with ${code}`)));
    });
    baseUrl = `http://127.0.0.1:${port}`;

    const res = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      body: new URLSearchParams({ email: "a@example.com", password: "a long password" }),
      redirect: "manual",
    });
    cookie = res.headers.get("set-cookie");
  });

  after(() => child.kill());

  it("keeps the session cookie off cross-site POSTs", () => {
    assert.match(cookie, /SameSite=Lax/i);
  });

  it("shows the requesting client's id as text on the consent page", async () => {
    const sid = cookie.split(";")[0];
    const query = new URLSearchParams({
      client_id: "<script>alert(1)</script>",
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "challenge",
    });
    await fetch(`${baseUrl}/oauth/authorize?${query}`, { headers: { cookie: sid }, redirect: "manual" });

    const page = await (await fetch(`${baseUrl}/oauth/consent`, { headers: { cookie: sid } })).text();
    assert.ok(!page.includes("<script>alert(1)</script>"));
    assert.ok(page.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  });

  it("logs no part of a non-Bearer Authorization header", async () => {
    await fetch(`${baseUrl}/mcp`, { method: "POST", headers: { authorization: "Basic c2VjcmV0OnBhc3N3b3Jk" } });
    await fetch(`${baseUrl}/mcp`, { method: "POST", headers: { authorization: "bm9zcGFjZXNlY3JldA" } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.match(output, /auth=non-bearer/);
    assert.ok(!output.includes("c2VjcmV0"));
    assert.ok(!output.includes("bm9zcGFjZXNlY3JldA"));
  });

  it("marks token responses as not cacheable", async () => {
    const res = await fetch(`${baseUrl}/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "x" }) });
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  describe("authorization code grant", () => {
    const verifier = "a".repeat(43);
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";

    before(async () => {
      process.env.DATA_DIR = dir;
      process.env.SERVER_SECRET_KEY = "00".repeat(32);
      const db = await import("../src/http/db.js");
      db.upsertAnyListCredentials(db.getUserByEmail("a@example.com").id, { username: "a@example.com", password: "pw" });
    });

    async function issueCode(clientId, { pkce = true } = {}) {
      const sid = cookie.split(";")[0];
      const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri });
      if (pkce) {
        query.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
        query.set("code_challenge_method", "S256");
      }
      await fetch(`${baseUrl}/oauth/authorize?${query}`, { headers: { cookie: sid }, redirect: "manual" });
      const res = await fetch(`${baseUrl}/oauth/consent`, {
        method: "POST",
        headers: { cookie: sid },
        body: new URLSearchParams({ approve: "yes" }),
        redirect: "manual",
      });
      return new URL(res.headers.get("location")).searchParams.get("code");
    }

    const redeem = (fields) => fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "authorization_code", code_verifier: verifier, ...fields }),
    });

    it("issues tokens for the client and redirect_uri the code was issued to", async () => {
      const code = await issueCode("client-1");
      const res = await redeem({ code, client_id: "client-1", redirect_uri: redirectUri });
      assert.equal(res.status, 200);
      assert.ok((await res.json()).access_token);
    });

    it("refuses a code presented with another redirect_uri", async () => {
      const code = await issueCode("client-1");
      const res = await redeem({ code, client_id: "client-1", redirect_uri: "http://localhost:1/cb" });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, "invalid_grant");
    });

    it("refuses a code presented by another client", async () => {
      const code = await issueCode("client-1");
      const res = await redeem({ code, client_id: "client-2", redirect_uri: redirectUri });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, "invalid_grant");
    });

    const refresh = (fields) => fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", ...fields }),
    });
    const refreshTokenFor = async (clientId, fields = {}) => {
      const res = await redeem({ code: await issueCode(clientId), client_id: clientId, ...fields });
      return (await res.json()).refresh_token;
    };

    it("refreshes for the client the refresh token was issued to", async () => {
      const res = await refresh({ refresh_token: await refreshTokenFor("client-1"), client_id: "client-1" });
      assert.equal(res.status, 200);
      assert.ok((await res.json()).refresh_token);
    });

    it("refuses a refresh token presented by another client, and keeps it", async () => {
      const token = await refreshTokenFor("client-1");
      const res = await refresh({ refresh_token: token, client_id: "client-2" });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, "invalid_grant");
      assert.equal((await refresh({ refresh_token: token, client_id: "client-1" })).status, 200);
    });

    describe("confidential client", () => {
      before(async () => {
        const db = await import("../src/http/db.js");
        db.createConfidentialClient({
          clientId: "conf-1",
          clientSecretHash: await bcrypt.hash("s3cret", 4),
          userId: db.getUserByEmail("a@example.com").id,
        });
      });

      it("must authenticate to refresh", async () => {
        const token = await refreshTokenFor("conf-1", { client_secret: "s3cret" });
        assert.equal((await refresh({ refresh_token: token, client_id: "conf-1" })).status, 401);
        assert.equal((await refresh({ refresh_token: token, client_id: "conf-1", client_secret: "wrong" })).status, 401);
        assert.equal((await refresh({ refresh_token: token, client_id: "conf-1", client_secret: "s3cret" })).status, 200);
      });

      it("must send its client_id to refresh", async () => {
        const token = await refreshTokenFor("conf-1", { client_secret: "s3cret" });
        assert.equal((await refresh({ refresh_token: token, client_secret: "s3cret" })).status, 401);
      });

      it("gets an OAuth error, not a server error, for a non-string secret", async () => {
        const token = await refreshTokenFor("conf-1", { client_secret: "s3cret" });
        const post = (body) => fetch(`${baseUrl}/oauth/token`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal((await post({ grant_type: "refresh_token", refresh_token: token, client_id: "conf-1", client_secret: 1 })).status, 401);
        assert.equal((await post({ grant_type: "client_credentials", client_id: "conf-1", client_secret: 1 })).status, 400);
        assert.equal((await post({ grant_type: "client_credentials", client_id: 1, client_secret: "s3cret" })).status, 400);
      });

      it("consumes a refresh token once", async () => {
        const db = await import("../src/http/db.js");
        const token = await refreshTokenFor("conf-1", { client_secret: "s3cret" });
        assert.equal(db.consumeRefreshToken(token), true);
        assert.equal(db.consumeRefreshToken(token), false);
      });

      it("must pass PKCE and authenticate to redeem a code", async () => {
        const post = (body) => fetch(`${baseUrl}/oauth/token`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ grant_type: "authorization_code", client_id: "conf-1", ...body }),
        });
        // issueCode sends a PKCE challenge
        assert.equal((await post({ code: await issueCode("conf-1"), client_secret: "s3cret", code_verifier: 1 })).status, 400);
        assert.equal((await post({ code: await issueCode("conf-1"), client_secret: "s3cret" })).status, 400);
        assert.equal((await post({ code: await issueCode("conf-1"), code_verifier: verifier })).status, 401);
        assert.equal((await post({ code: await issueCode("conf-1"), code_verifier: verifier, client_secret: "s3cret" })).status, 200);
      });

      it("redeems a code issued without PKCE with its secret alone, refusing a verifier", async () => {
        const post = (body) => fetch(`${baseUrl}/oauth/token`, {
          method: "POST",
          body: new URLSearchParams({ grant_type: "authorization_code", client_id: "conf-1", client_secret: "s3cret", ...body }),
        });
        assert.equal((await post({ code: await issueCode("conf-1", { pkce: false }), code_verifier: verifier })).status, 400);
        assert.equal((await post({ code: await issueCode("conf-1", { pkce: false }) })).status, 200);
      });

      it("does not consume an expired refresh token", async () => {
        const db = await import("../src/http/db.js");
        const token = await refreshTokenFor("conf-1", { client_secret: "s3cret" });
        db.getDb().prepare("UPDATE oauth_tokens SET refresh_expires_at = 0 WHERE refresh_token = ?").run(token);
        assert.equal(db.consumeRefreshToken(token), false);
      });

      it("rotates a refresh token once when two refreshes overlap", async () => {
        const token = await refreshTokenFor("conf-1", { client_secret: "s3cret" });
        const fields = { refresh_token: token, client_id: "conf-1", client_secret: "s3cret" };
        const statuses = (await Promise.all([refresh(fields), refresh(fields)])).map(r => r.status).sort();
        assert.deepEqual(statuses, [200, 400]);
      });
    });
  });
});

describe("HTTP server startup", () => {
  it("exits when SERVER_SECRET_KEY is not hex", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "anylist-mcp-http-"));
    writeFileSync(path.join(dir, "allowed-emails.txt"), "a@example.com\n");
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/http/index.js", import.meta.url))], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        PORT: "0",
        DATA_DIR: dir,
        ALLOWED_EMAILS_FILE: path.join(dir, "allowed-emails.txt"),
        SERVER_SECRET_KEY: "zz".repeat(32),
        SESSION_SECRET: "test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (data) => { stderr += data; });
    // A server that starts instead of exiting is killed, failing the test.
    const timer = setTimeout(() => child.kill(), 5000);
    const code = await new Promise((resolve) => child.on("exit", resolve));
    clearTimeout(timer);
    assert.equal(code, 1);
    assert.match(stderr, /SERVER_SECRET_KEY must be a 64-character hex string/);
  });
});
