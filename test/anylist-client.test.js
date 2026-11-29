import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AnyListClient from '../src/anylist-client.js';
import { AnyList, pb, formPart, startAnyListStandIn } from './anylist-stand-in.js';
import { register as registerShopping } from '../src/tools/shopping.js';
import { register as registerHealth } from '../src/tools/health.js';
import { createMockServer } from './tools/helpers.js';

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
  after(() => standIn.close());

  const newClient = () => new AnyListClient({
    username: 'a@example.com',
    password: 'pw',
    defaultListName: 'Groceries',
    storageDir: mkdtempSync(path.join(tmpdir(), 'anylist-client-test-')),
  });

  // A client already signed in, without saved files.
  const signedInClient = () => {
    const anyList = standIn.attach(new AnyList({ email: 'x', password: 'x', credentialsFile: null, userDataFile: null }));
    anyList.clientId = 'test-client';
    anyList.accessToken = 'test-token';
    const client = newClient();
    client.client = anyList;
    return client;
  };

  it('shares one sign-in between concurrent first calls', async () => {
    standIn.tokensIssued = 0;
    standIn.sockets = [];
    const client = newClient();

    await Promise.all([client.connect(), client.login(), client.connect()]);

    assert.equal(standIn.tokensIssued, 1);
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

  it('reports a failed update to an existing item', async () => {
    standIn.userData.shoppingListsResponse.newLists[0].items = [
      { identifier: 'milk', listId: 'groceries', name: 'Milk', checked: false },
    ];
    standIn.respond = (request, res) => {
      if (request.url !== '/data/shopping-lists/update') return false;
      res.statusCode = 500;
      res.end();
      return true;
    };
    const client = signedInClient();
    await client.connect();

    try {
      await assert.rejects(() => client.addItem('Milk', 2), /Failed to add item "Milk"/);
    } finally {
      standIn.respond = null;
      standIn.userData.shoppingListsResponse.newLists[0].items = [];
    }
  });

  it("reports a meal plan event's own day east of UTC+12", async () => {
    const tz = process.env.TZ;
    process.env.TZ = 'Pacific/Auckland'; // UTC+13 in January
    standIn.userData.mealPlanningCalendarResponse = {
      calendarId: 'calendar',
      responseVersion: 1,
      events: [{ identifier: 'e-1', calendarId: 'calendar', date: '2026-01-15', title: 'Soup' }],
    };
    try {
      const [event] = await signedInClient().getMealPlanEvents();
      assert.equal(event.date, '2026-01-15');
    } finally {
      if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
      delete standIn.userData.mealPlanningCalendarResponse;
    }
  });

  describe('shopping tool for an account with no default list', () => {
    const lists = standInLists => {
      standIn.userData.shoppingListsResponse.newLists = standInLists;
    };
    let shopping, health, envListName, client;
    beforeEach(() => {
      envListName = process.env.ANYLIST_LIST_NAME;
      delete process.env.ANYLIST_LIST_NAME;
      client = signedInClient();
      client.defaultListName = null;
      const { server, handlers } = createMockServer();
      registerShopping(server, () => Promise.resolve(client));
      registerHealth(server, () => Promise.resolve(client));
      shopping = handlers.shopping;
      health = handlers.health_check;
    });
    afterEach(() => {
      if (envListName !== undefined) process.env.ANYLIST_LIST_NAME = envListName;
      lists([{ identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] }]);
    });

    it('lists the lists', async () => {
      lists([
        { identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] },
        { identifier: 'hardware', name: 'Hardware', timestamp: 1, items: [] },
      ]);
      const result = await shopping({ action: 'list_lists' });
      assert.equal(result.isError, undefined, result.content[0].text);
      assert.match(result.content[0].text, /Available lists \(2\)/);
    });

    it('asks for a list when there are several', async () => {
      lists([
        { identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] },
        { identifier: 'hardware', name: 'Hardware', timestamp: 1, items: [] },
      ]);
      const result = await shopping({ action: 'list_items' });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /Multiple lists available \(Groceries, Hardware\)\. Please specify a list_name/);
    });

    it('uses the only list', async () => {
      lists([{ identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [{ identifier: 'milk', listId: 'groceries', name: 'Milk', checked: false }] }]);
      const result = await shopping({ action: 'list_items' });
      assert.match(result.content[0].text, /Shopping list "Groceries" \(1 items\)/);
      const added = await shopping({ action: 'add_item', name: 'Eggs' });
      assert.match(added.content[0].text, /Successfully added "Eggs" to list "Groceries"/);
    });

    it('checks the connection without a list', async () => {
      const result = await health({});
      assert.equal(result.isError, undefined, result.content[0].text);
    });

    it('keeps the selected list while another call lists the lists', async () => {
      lists([
        { identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] },
        { identifier: 'hardware', name: 'Hardware', timestamp: 1, items: [] },
      ]);
      await shopping({ action: 'list_items', list_name: 'Hardware' });
      await shopping({ action: 'list_lists' });
      await health({});
      assert.equal(client.targetList?.name, 'Hardware');
    });
  });

  it('assigns a store whose name differs only in case', async () => {
    standIn.userData.shoppingListsResponse.listResponses = [
      { listId: 'groceries', isFullSync: true, stores: [{ identifier: 's-costco', listId: 'groceries', name: 'Costco' }] },
    ];
    standIn.requests = [];
    try {
      const client = signedInClient();
      const { server, handlers } = createMockServer();
      registerShopping(server, () => Promise.resolve(client));
      const result = await handlers.shopping({ action: 'add_item', name: 'Milk', store_name: 'costco' });
      assert.equal(result.isError, undefined, result.content[0].text);
      const ops = standIn.requests
        .filter(r => r.url === '/data/shopping-lists/update')
        .flatMap(r => pb.PBListOperationList.decode(formPart(r.body, 'operations')).operations);
      assert.ok(ops.some(op => op.metadata.handlerId === 'add-list-item-store-id'), ops.map(op => op.metadata.handlerId).join());
    } finally {
      standIn.userData.shoppingListsResponse.listResponses = [];
    }
  });

  it('imports a recipe whose page gives ISO 8601 times', async () => {
    const page = http.createServer((req, res) => res.end(`<script type="application/ld+json">${JSON.stringify({
      '@type': 'Recipe', name: 'Soup', recipeIngredient: ['1 onion'], recipeInstructions: ['Simmer it all'], prepTime: 'PT15M', cookTime: 'PT1H5M',
    })}</script>`));
    await new Promise((resolve) => page.listen(0, '127.0.0.1', resolve));
    standIn.requests = [];
    try {
      const result = await signedInClient().importRecipeFromUrl(`http://127.0.0.1:${page.address().port}/soup`);
      assert.equal(result.method, 'normalizer');
      const [op] = standIn.requests
        .filter(r => r.url === '/data/user-recipe-data/update')
        .flatMap(r => pb.PBRecipeOperationList.decode(formPart(r.body, 'operations')).operations);
      assert.equal(op.recipe.prepTime, 15 * 60);
      assert.equal(op.recipe.cookTime, 65 * 60);
    } finally {
      page.close();
    }
  });

  it('sends no meal plan event for a date that is not YYYY-MM-DD', async () => {
    standIn.userData.mealPlanningCalendarResponse = { calendarId: 'calendar', events: [] };
    standIn.requests = [];
    try {
      const client = signedInClient();
      for (const date of ['next friday', '2026-02-30', '2026-1-5']) {
        await assert.rejects(() => client.createMealPlanEvent({ date, title: 'Soup' }), /Invalid date/);
      }
      assert.equal(standIn.requests.filter(r => r.url === '/data/meal-planning-calendar/update').length, 0);
    } finally {
      delete standIn.userData.mealPlanningCalendarResponse;
    }
  });
});
