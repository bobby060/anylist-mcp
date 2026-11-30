import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AnyListClient from '../src/anylist-client.js';
import { startAnyListStandIn } from './anylist-stand-in.js';

const waitFor = async (condition) => {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('AnyListClient sign-in against a stand-in AnyList', () => {
  let standIn;
  before(async () => {
    // anylist-js saves its tokens in the home directory.
    process.env.HOME = mkdtempSync(path.join(tmpdir(), 'anylist-client-home-'));
    standIn = await startAnyListStandIn();
  });
  after(() => standIn.close());

  const newClient = () => new AnyListClient({
    username: 'a@example.com',
    password: 'pw',
    defaultListName: 'Groceries',
  });

  it('shares one sign-in between concurrent first calls', async () => {
    standIn.tokensIssued = 0;
    standIn.sockets = [];
    const client = newClient();

    await Promise.all([client.connect(), client.login(), client.connect()]);

    assert.equal(standIn.tokensIssued, 1);
    await waitFor(() => standIn.openSockets() === 1);
    assert.equal(standIn.sockets.length, 1);
    await client.disconnect();
    await waitFor(() => standIn.openSockets() === 0);
  });

  it('closes a sign-in that finishes after disconnect', async () => {
    standIn.sockets = [];
    const client = newClient();

    const signingIn = client.login();
    await client.disconnect();
    await signingIn;

    assert.equal(client.client, null);
    await waitFor(() => standIn.openSockets() === 0);
  });

  it('closes the websocket of a sign-in whose first read fails', async () => {
    standIn.sockets = [];
    standIn.respond = (request, res) => {
      if (request.url !== '/data/user-data/get') return false;
      res.statusCode = 500;
      res.end();
      return true;
    };
    try {
      const client = newClient();
      await assert.rejects(() => client.connect());
      assert.equal(client.client, null);
      await waitFor(() => standIn.sockets.length > 0 && standIn.openSockets() === 0);
    } finally {
      standIn.respond = null;
    }
  });
});
