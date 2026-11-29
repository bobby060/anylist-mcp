import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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

  it("logs the bytes each request received and sent", async () => {
    const body = JSON.stringify({ token: "x" });
    const res = await fetch(`${baseUrl}/oauth/revoke`, { method: "POST", headers: { "content-type": "application/json" }, body });
    const sent = (await res.arrayBuffer()).byteLength;
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.match(output, new RegExp(`POST /oauth/revoke → ${res.status} in:${body.length}B out:${sent}B `));
  });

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

    async function issueCode(clientId) {
      const sid = cookie.split(";")[0];
      const query = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      });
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
