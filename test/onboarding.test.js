import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import session from "express-session";
import { AnyList, startAnyListStandIn } from "./anylist-stand-in.js";

// Set before the server modules load: db.js reads DATA_DIR on import, and
// anylist-js defaults its files to the home directory.
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "anylist-mcp-onboarding-"));
process.env.HOME = mkdtempSync(path.join(tmpdir(), "anylist-mcp-home-"));
process.env.SERVER_SECRET_KEY = "00".repeat(32);
const db = await import("../src/http/db.js");
const { verifyCredentials, default: onboardingRouter } = await import("../src/http/onboarding.js");
const { anyListStorageDir, getOrCreateSession, evictSession } = await import("../src/http/session-manager.js");

// Minimal stand-in for AnyListClient: login() succeeds or throws like the real one,
// connect() resolves the list or throws "not found".
function fakeClient({ loginOk = true, lists = ["Groceries"] } = {}) {
  return {
    client: null,
    calls: [],
    async login() {
      this.calls.push("login");
      if (!loginOk) throw new Error("Failed to connect to AnyList: Response code 401 (Unauthorized)");
      this.client = {};
    },
    async connect(name) {
      this.calls.push(`connect:${name}`);
      if (!lists.includes(name)) throw new Error(`Failed to connect to AnyList: List "${name}" not found.`);
    },
    async disconnect() {
      this.calls.push("disconnect");
    },
  };
}

describe("verifyCredentials", () => {
  it("rejects bad credentials when no default list is given", async () => {
    const client = fakeClient({ loginOk: false });
    const error = await verifyCredentials(client, "");
    assert.match(error, /401/);
    assert.deepEqual(client.calls, ["login", "disconnect"]);
  });

  it("rejects bad credentials when a default list is given", async () => {
    const error = await verifyCredentials(fakeClient({ loginOk: false }), "Groceries");
    assert.match(error, /401/);
  });

  it("accepts good credentials without a default list", async () => {
    const client = fakeClient();
    assert.equal(await verifyCredentials(client, undefined), null);
    assert.deepEqual(client.calls, ["login", "disconnect"]);
  });

  it("accepts good credentials with an existing default list", async () => {
    const client = fakeClient();
    assert.equal(await verifyCredentials(client, "Groceries"), null);
    assert.deepEqual(client.calls, ["login", "connect:Groceries", "disconnect"]);
  });

  it("still accepts good credentials when the default list doesn't exist", async () => {
    assert.equal(await verifyCredentials(fakeClient(), "Typo List"), null);
  });
});

describe("POST /setup: which AnyList account a user's session signs in to", () => {
  let standIn;
  let server;
  let baseUrl;
  const subject = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url")).sub;

  // Tokens for `account` saved where `email`'s session reads them, encrypted with `password`.
  function saveTokens(userId, email, password, account) {
    const dir = anyListStorageDir(userId, email);
    const token = `x.${Buffer.from(JSON.stringify({ sub: account })).toString("base64url")}.x`;
    const tokens = { clientId: account, accessToken: token, refreshToken: account };
    writeFileSync(path.join(dir, "credentials"), new AnyList({ email, password })._encryptCredentials(tokens, password));
  }

  function setup(userId, fields) {
    return fetch(`${baseUrl}/setup`, {
      method: "POST",
      headers: { "x-test-user": userId },
      body: new URLSearchParams({ anylist_password: "pw", default_list: "Groceries", ...fields }),
      redirect: "manual",
    });
  }

  async function sessionAccount(userId) {
    const client = await getOrCreateSession(userId);
    await client.login();
    const uid = client.client.uid;
    evictSession(userId);
    return uid;
  }

  before(async () => {
    standIn = await startAnyListStandIn();
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.use(session({ secret: "test", resave: false, saveUninitialized: false }));
    app.use((req, _res, next) => { req.session.userId = req.headers["x-test-user"]; next(); });
    app.use(onboardingRouter);
    server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await standIn.close();
  });

  const cases = [
    {
      name: "switching to another account with the same password",
      run: async (u) => {
        saveTokens(u, "old@example.com", "pw", "old");
        const res = await setup(u, { anylist_username: "new@example.com" });
        assert.equal(res.headers.get("location"), "/setup?saved=1");
      },
      saved: "new@example.com",
      account: "uid-new@example.com",
    },
    {
      name: "a check that signs in and then fails",
      run: async (u) => {
        saveTokens(u, "old@example.com", "pw", "old");
        standIn.respond = (request, res) => {
          if (request.url !== "/data/user-data/get") return false;
          res.statusCode = 500;
          res.end();
          return true;
        };
        try {
          const res = await setup(u, { anylist_username: "new@example.com" });
          assert.equal(res.headers.get("location"), "/setup");
        } finally {
          standIn.respond = null;
        }
      },
      saved: "old@example.com",
      account: "old",
    },
    {
      name: "the replaced account's session saving its tokens after setup",
      run: async (u) => {
        const res = await setup(u, { anylist_username: "new@example.com" });
        assert.equal(res.headers.get("location"), "/setup?saved=1");
        saveTokens(u, "old@example.com", "pw", "old"); // a refresh that was in flight
      },
      saved: "new@example.com",
      account: "uid-new@example.com",
    },
    {
      name: "a new password for the same account",
      run: async (u) => {
        saveTokens(u, "old@example.com", "old-pw", "stale");
        const res = await setup(u, { anylist_username: "old@example.com", anylist_password: "new-pw" });
        assert.equal(res.headers.get("location"), "/setup?saved=1");
      },
      saved: "old@example.com",
      account: "uid-old@example.com",
    },
  ];

  for (const [i, c] of cases.entries()) {
    it(c.name, async () => {
      const u = `setup-user-${i}`;
      db.createUser({ id: u, email: `${u}@example.com` });
      db.upsertAnyListCredentials(u, { username: "old@example.com", password: "pw", defaultListName: null });

      await c.run(u);

      assert.equal(db.getAnyListCredentials(u).username, c.saved);
      assert.equal(await sessionAccount(u), c.account);
      const deadline = Date.now() + 3000;
      while (standIn.openSockets() > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(standIn.openSockets(), 0);
      assert.equal(existsSync(path.join(process.env.HOME, ".anylist_credentials")), false);
    });
  }
});
