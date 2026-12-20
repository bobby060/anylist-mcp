import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startAnyListStandIn } from './anylist-stand-in.js';
import { createMockServer } from './tools/helpers.js';
import { register as registerShopping } from '../src/tools/shopping.js';
import { register as registerRecipes } from '../src/tools/recipes.js';
import { register as registerMealPlan } from '../src/tools/meal-plan.js';
import { register as registerCollections } from '../src/tools/recipe-collections.js';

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

    const list = await client.connect('Costco');
    assert.equal(list.name, 'Costco');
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

    const list = await client.connect('Groceries');
    assert.deepEqual(list.items.map((i) => i.name), ['Milk']);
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
    const list = await client.connect('Groceries');

    // Hold the add on the wire while another call syncs the list without it.
    let release;
    standIn.respond = (request, res) => {
      if (request.url !== '/data/shopping-lists/update' || release) return false;
      release = () => res.end('');
      return true;
    };
    try {
      const adding = client.addItem(list, 'Milk', 1, null, 'other', 'Costco');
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

  it('adds every item to its own list while another call uses a different list', async () => {
    lists().splice(1);
    lists()[0] = { ...lists()[0], timestamp: 5, items: [] };
    lists().push({ identifier: 'costco', name: 'Costco', timestamp: 5, items: [] });
    const client = newClient();
    await client.connect('Groceries');
    const { server, handlers } = createMockServer();
    registerShopping(server, async () => client);

    // Hold the first add on the wire while a call on another list runs.
    const before = standIn.requests.length;
    let release;
    standIn.respond = (request, res) => {
      if (request.url !== '/data/shopping-lists/update' || release) return false;
      release = () => res.end('');
      return true;
    };
    try {
      const adding = handlers.shopping({ action: 'add_items', list_name: 'Groceries', items: ['Milk', 'Eggs'] });
      await waitFor(() => release);
      await handlers.shopping({ action: 'list_items', list_name: 'Costco' });
      release();
      const result = await adding;
      assert.match(result.content[0].text, /Added 2 of 2 items to list "Groceries"/);
    } finally {
      standIn.respond = null;
    }

    const adds = standIn.requests.slice(before).filter((r) => r.url === '/data/shopping-lists/update');
    assert.equal(adds.length, 2);
    for (const add of adds) {
      assert.ok(!add.body.toString('latin1').includes('costco'), 'an item went to Costco');
    }
  });

  for (const [tool, call] of [
    ['recipes', (h) => h.recipes({ action: 'list' })],
    ['recipe_collections', (h) => h.recipe_collections({ action: 'list' })],
  ]) it(`syncs once per ${tool} list while the websocket is down`, async () => {
    lists().splice(1);
    standIn.closeSockets = true;
    try {
      const client = new AnyListClient({
        username: 'a@example.com',
        password: 'pw',
        storageDir: mkdtempSync(path.join(tmpdir(), 'anylist-client-test-')),
      });
      clients.push(client);
      const { server, handlers } = createMockServer();
      registerRecipes(server, async () => client);
      registerCollections(server, async () => client);
      // No default list: the recipes tool doesn't need one.
      const syncsDuring = async (fn) => {
        const before = standIn.requests.length;
        const result = await fn();
        assert.ok(!result.isError, result.content[0].text);
        return standIn.requests.slice(before).filter((r) => r.url === '/data/user-data/get').length;
      };

      assert.equal(await syncsDuring(() => call(handlers)), 1);
      assert.equal(await syncsDuring(() => call(handlers)), 1);
    } finally {
      standIn.closeSockets = false;
    }
  });

  // A client restarted from its saved copy of the account, then a change made
  // elsewhere: each write must find what it acts on in AnyList's data, not in
  // the saved copy.
  const afterRestart = [
    {
      name: 'deletes a recipe added elsewhere',
      change: (data) => { data.recipeDataResponse.recipes = [{ identifier: 'soup', name: 'Soup' }]; },
      call: (h) => h.recipes({ action: 'delete', name: 'Soup' }),
    },
    {
      name: 'updates a recipe added elsewhere',
      change: (data) => { data.recipeDataResponse.recipes = [{ identifier: 'soup', name: 'Soup' }]; },
      call: (h) => h.recipes({ action: 'update', name: 'Soup', note: 'More salt' }),
    },
    {
      name: 'deletes a meal plan event added elsewhere',
      change: (data) => {
        data.mealPlanningCalendarResponse = {
          calendarId: 'calendar',
          responseVersion: 1,
          isFullSync: true,
          events: [{ identifier: 'dinner', calendarId: 'calendar', title: 'Dinner', date: '2099-01-01' }],
        };
      },
      call: (h) => h.meal_plan({ action: 'delete_event', event_id: 'dinner' }),
    },
    {
      name: 'deletes a collection added elsewhere',
      change: (data) => { data.recipeDataResponse.recipeCollections = [{ identifier: 'dinners', name: 'Dinners', recipeIds: [] }]; },
      call: (h) => h.recipe_collections({ action: 'delete', name: 'Dinners' }),
    },
    {
      name: 'puts a recipe added elsewhere in a new collection',
      change: (data) => { data.recipeDataResponse.recipes = [{ identifier: 'soup', name: 'Soup' }]; },
      call: (h) => h.recipe_collections({ action: 'create', name: 'Soups', recipe_names: ['Soup'] }),
      saves: 'soup',
    },
  ];

  for (const c of afterRestart) {
    it(`after a restart, ${c.name}`, async () => {
      lists().splice(1);
      const initial = structuredClone(standIn.userData);
      const storageDir = mkdtempSync(path.join(tmpdir(), 'anylist-client-test-'));
      const make = () => {
        const client = new AnyListClient({ username: 'a@example.com', password: 'pw', defaultListName: 'Groceries', storageDir });
        clients.push(client);
        return client;
      };
      try {
        const first = make();
        await first.connect();
        await waitFor(() => existsSync(path.join(storageDir, 'user-data.json')));
        await first.disconnect();

        c.change(standIn.userData);
        const client = make();
        const { server, handlers } = createMockServer();
        registerRecipes(server, async () => client);
        registerMealPlan(server, async () => client);
        registerCollections(server, async () => client);
        const before = standIn.requests.length;
        const result = await c.call(handlers);
        assert.ok(!result.isError, result.content[0].text);
        if (c.saves) {
          const saved = standIn.requests.slice(before).filter((r) => r.url.startsWith('/data/') && r.url !== '/data/user-data/get');
          assert.ok(saved.some((r) => r.body.includes(c.saves)), `no saved request mentions ${c.saves}`);
        }
      } finally {
        standIn.userData = initial;
      }
    });
  }

  it('signs in no more once disconnected', async () => {
    const client = newClient();
    await client.login();
    await client.disconnect();
    const socketsBefore = standIn.sockets.length;

    // A call that held this client across its eviction, e.g. while it asked the user something.
    await assert.rejects(client.login(), /disconnected/);
    await assert.rejects(client.connect('Groceries'), /disconnected/);
    assert.equal(standIn.sockets.length, socketsBefore);
  });

  for (const checked of [false, true]) {
    it(`reports a failed save of an existing ${checked ? 'checked' : 'unchecked'} item`, async () => {
      lists().splice(1);
      lists()[0].items = [{ identifier: 'milk', listId: 'groceries', name: 'Milk', checked }];
      const client = newClient();
      const list = await client.connect('Groceries');
      standIn.respond = (request, res) => {
        if (request.url !== '/data/shopping-lists/update') return false;
        res.statusCode = 500;
        res.end();
        return true;
      };
      try {
        await assert.rejects(client.addItem(list, 'Milk', 2), /Failed to add item "Milk"/);
      } finally {
        standIn.respond = null;
        lists()[0].items = [];
      }
    });
  }

  it('closes a sign-in still running when it disconnects', async () => {
    const client = newClient();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const tokenAsked = new Promise((resolve) => {
      standIn.respond = async (request) => {
        if (request.url !== '/auth/token') return false;
        standIn.respond = null;
        resolve();
        await held;
        return false;
      };
    });

    const signIn = client.login();
    await tokenAsked;
    const done = client.disconnect();
    release();
    await Promise.all([signIn, done]);

    assert.equal(client.client, null);
    await waitFor(() => standIn.openSockets() === 0);
  });

  it('shares one sign-in between concurrent first calls', async () => {
    lists().splice(1);
    const tokensBefore = standIn.tokensIssued;
    const socketsBefore = standIn.sockets.length;
    const client = newClient();

    await Promise.all([client.connect('Groceries'), client.login(), client.connect('Groceries')]);

    assert.equal(standIn.tokensIssued - tokensBefore, 1);
    assert.equal(standIn.sockets.length - socketsBefore, 1);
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
