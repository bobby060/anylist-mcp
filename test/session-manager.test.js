import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAnyListStandIn } from "./anylist-stand-in.js";

const waitFor = async (condition) => {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("session manager", () => {
  let getOrCreateSession, evictSession;
  let standIn;

  before(async () => {
    standIn = await startAnyListStandIn();
    process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "anylist-mcp-test-"));
    // anylist-js saves its tokens in the home directory.
    process.env.HOME = mkdtempSync(path.join(tmpdir(), "anylist-mcp-home-"));
    process.env.SERVER_SECRET_KEY = "00".repeat(32);
    const db = await import("../src/http/db.js");
    db.createUser({ id: "user-a", email: "a@example.com" });
    db.upsertAnyListCredentials("user-a", { username: "a@example.com", password: "pw", defaultListName: "Groceries" });
    ({ getOrCreateSession, evictSession } = await import("../src/http/session-manager.js"));
  });

  after(() => standIn.close());

  it("closes the websocket when a session is evicted", async () => {
    const client = await getOrCreateSession("user-a");
    await client.login();
    await waitFor(() => standIn.openSockets() === 1);

    evictSession("user-a");
    await waitFor(() => standIn.openSockets() === 0);

    assert.equal(standIn.openSockets(), 0);
    assert.notEqual(await getOrCreateSession("user-a"), client);
    evictSession("user-a");
  });

  it("refuses a new sign-in on an evicted session", async () => {
    const client = await getOrCreateSession("user-a");
    evictSession("user-a");
    // A websocket opened now would have nothing left to close it.
    await assert.rejects(client.login(), /closed/);
    assert.equal(standIn.openSockets(), 0);
  });
});
