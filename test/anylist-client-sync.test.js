import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startAnyListStandIn } from './anylist-stand-in.js';

// anylist-js keeps its default files in the home directory.
process.env.HOME = mkdtempSync(path.join(tmpdir(), 'anylist-mcp-home-'));
const { default: AnyListClient } = await import('../src/anylist-client.js');

const waitFor = async (condition) => {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('AnyListClient against a stand-in AnyList', () => {
  let standIn;
  before(async () => { standIn = await startAnyListStandIn(); });
  after(async () => {
    await standIn.close();
    rmSync(process.env.HOME, { recursive: true, force: true });
  });

  const clients = [];
  afterEach(async () => {
    const done = clients.splice(0);
    await Promise.all(done.map((c) => c.disconnect()));
    for (const c of done) rmSync(c._storageDir, { recursive: true, force: true });
  });

  const lists = () => standIn.userData.shoppingListsResponse.newLists;

  // AnyList tells the client over the websocket that the account changed.
  const push = async (client, message) => {
    await waitFor(() => standIn.openSockets() > 0);
    for (const socket of standIn.sockets) socket.send(message);
    await waitFor(() => client.client._userDataStale);
  };

  const newClient = () => {
    const client = new AnyListClient({
      username: 'a@example.com',
      password: 'pw',
      storageDir: mkdtempSync(path.join(tmpdir(), 'anylist-client-test-')),
    });
    clients.push(client);
    return client;
  };

  it('finds a list created after sign-in once AnyList pushes the change', async () => {
    lists().splice(1);
    const client = newClient();
    await client.connect('Groceries');

    lists().push({ identifier: 'costco', name: 'Costco', timestamp: 2, items: [] });
    await push(client, 'refresh-shopping-lists');

    await client.connect('Costco');
    assert.equal(client.targetList.name, 'Costco');
    assert.deepEqual(client.getLists().map((l) => l.name), ['Groceries', 'Costco']);
  });

  it('shows items added to the selected list after a push', async () => {
    lists().splice(1);
    lists()[0].items = [];
    const client = newClient();
    await client.connect('Groceries');

    lists()[0] = {
      ...lists()[0],
      timestamp: 3,
      items: [{ identifier: 'milk', listId: 'groceries', name: 'Milk', checked: false }],
    };
    await push(client, 'refresh-shopping-lists');

    await client.connect('Groceries');
    assert.deepEqual(client.targetList.items.map((i) => i.name), ['Milk']);
  });

  it('sets the store on an item added while another call re-syncs the list', async () => {
    lists().splice(1);
    lists()[0] = { ...lists()[0], timestamp: 4, items: [] };
    standIn.userData.shoppingListsResponse.listResponses = [{
      listId: 'groceries',
      isFullSync: true,
      stores: [{ identifier: 'costco', listId: 'groceries', name: 'Costco' }],
    }];
    const client = newClient();
    await client.connect('Groceries');

    // Hold the add on the wire while another call syncs the list without it.
    let release;
    standIn.respond = (request, res) => {
      if (request.url !== '/data/shopping-lists/update' || release) return false;
      release = () => res.end('');
      return true;
    };
    try {
      const adding = client.addItem('Milk', 1, null, 'other', 'Costco');
      await waitFor(() => release);
      await push(client, 'refresh-shopping-lists');
      await client.connect('Groceries');
      release();
      await adding;
    } finally {
      standIn.respond = null;
      standIn.userData.shoppingListsResponse.listResponses = [];
    }

    const updates = standIn.requests.filter((r) => r.url === '/data/shopping-lists/update');
    assert.ok(updates.at(-1).body.toString('latin1').includes('add-list-item-store-id'));
  });

  it('syncs once on the first call while the websocket is down', async () => {
    lists().splice(1);
    standIn.closeSockets = true;
    try {
      const client = newClient();
      const before = standIn.requests.length;
      await client.connect('Groceries');
      const syncs = standIn.requests.slice(before).filter((r) => r.url === '/data/user-data/get');
      assert.equal(syncs.length, 1);
    } finally {
      standIn.closeSockets = false;
    }
  });

  it('keeps its AnyList tokens and account copy in its storage directory', async () => {
    lists().splice(1);
    const client = newClient();
    await client.connect('Groceries');

    assert.ok(existsSync(path.join(client._storageDir, 'credentials')));
    assert.ok(existsSync(path.join(client._storageDir, 'user-data.json')));
    assert.ok(!existsSync(path.join(process.env.HOME, '.anylist_user_data.json')));
  });
});
