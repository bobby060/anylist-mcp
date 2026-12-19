import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";

const dataDir = mkdtempSync(path.join(tmpdir(), "anylist-session-test-"));
process.env.DATA_DIR = dataDir;
process.env.SERVER_SECRET_KEY = "0".repeat(64);
process.env.ANYLIST_SESSION_IDLE_MINUTES = "1";

// db.js reads DATA_DIR at import time, so import after setting env.
const { createUser, upsertAnyListCredentials } = await import("../src/http/db.js");
const { anyListStorageDir, getOrCreateSession, evictSession } = await import("../src/http/session-manager.js");

let n = 0;
function newUser() {
  const id = `user-${++n}`;
  createUser({ id, email: `${id}@example.com` });
  upsertAnyListCredentials(id, { username: "u@example.com", password: "pw" });
  return id;
}

describe("session-manager", () => {
  before(() => mock.timers.enable({ apis: ["setTimeout"] }));
  after(() => {
    mock.timers.reset();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("keeps each user's AnyList files on the data volume, one directory per AnyList account", async () => {
    const userId = newUser();
    const client = await getOrCreateSession(userId);
    assert.equal(path.dirname(client._storageDir), path.join(dataDir, "anylist", userId));
    assert.ok(existsSync(client._storageDir));
    assert.equal(anyListStorageDir(userId, " U@Example.com "), client._storageDir);
    assert.notEqual(anyListStorageDir(userId, "other@example.com"), client._storageDir);
    evictSession(userId);
  });

  it("evictSession disconnects the client and the next call gets a new one", async () => {
    const userId = newUser();
    const client = await getOrCreateSession(userId);
    const disconnect = mock.method(client, "disconnect", async () => {});

    evictSession(userId);

    assert.equal(disconnect.mock.callCount(), 1);
    assert.notEqual(await getOrCreateSession(userId), client);
    evictSession(userId);
  });

  it("disconnects the client when the idle timeout fires", async () => {
    const userId = newUser();
    const client = await getOrCreateSession(userId);
    const disconnect = mock.method(client, "disconnect", async () => {});

    mock.timers.tick(60 * 1000);

    assert.equal(disconnect.mock.callCount(), 1);
    assert.notEqual(await getOrCreateSession(userId), client);
    evictSession(userId);
  });

  it("evicts a client that never connected without error", async () => {
    const userId = newUser();
    const client = await getOrCreateSession(userId);
    assert.equal(client.client, null);

    assert.doesNotThrow(() => evictSession(userId));
  });

  it("ignores eviction of an unknown user", () => {
    assert.doesNotThrow(() => evictSession("nobody"));
  });
});
