import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import AnyListClient from '../src/anylist-client.js';
import { pb, formPart, startAnyListStandIn } from './anylist-stand-in.js';
import { register as registerShopping } from '../src/tools/shopping.js';
import { register as registerHealth } from '../src/tools/health.js';
import { createMockServer } from './tools/helpers.js';

describe('AnyListClient against a stand-in AnyList', () => {
  let standIn;
  before(async () => { standIn = await startAnyListStandIn(); });
  after(() => standIn.close());

  // A client already signed in, with the stand-in's lists loaded.
  const signedInClient = async () => {
    const client = new AnyListClient({ username: 'a@example.com', password: 'pw', defaultListName: 'Groceries' });
    client.client = standIn.client();
    await client.client.getLists();
    return client;
  };

  const lists = (newLists) => {
    standIn.userData.shoppingListsResponse.newLists = newLists;
  };
  afterEach(() => {
    lists([{ identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] }]);
    standIn.userData.shoppingListsResponse.listResponses = [];
  });

  describe('shopping tool for an account with no default list', () => {
    let shopping, health, envListName, client;
    beforeEach(async () => {
      envListName = process.env.ANYLIST_LIST_NAME;
      delete process.env.ANYLIST_LIST_NAME;
    });
    afterEach(() => {
      if (envListName !== undefined) process.env.ANYLIST_LIST_NAME = envListName;
    });

    const setUp = async () => {
      client = await signedInClient();
      client.defaultListName = null;
      const { server, handlers } = createMockServer();
      registerShopping(server, () => Promise.resolve(client));
      registerHealth(server, () => Promise.resolve(client));
      shopping = handlers.shopping;
      health = handlers.health_check;
    };

    it('lists the lists', async () => {
      lists([
        { identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] },
        { identifier: 'hardware', name: 'Hardware', timestamp: 1, items: [] },
      ]);
      await setUp();
      const result = await shopping({ action: 'list_lists' });
      assert.equal(result.isError, undefined, result.content[0].text);
      assert.match(result.content[0].text, /Available lists \(2\)/);
    });

    it('asks for a list when there are several', async () => {
      lists([
        { identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] },
        { identifier: 'hardware', name: 'Hardware', timestamp: 1, items: [] },
      ]);
      await setUp();
      const result = await shopping({ action: 'add_item', name: 'Eggs' });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /Multiple lists available \(Groceries, Hardware\)\. Please specify a list_name/);
    });

    it('uses the only list', async () => {
      lists([{ identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [{ identifier: 'milk', listId: 'groceries', name: 'Milk', checked: false }] }]);
      await setUp();
      const result = await shopping({ action: 'list_items' });
      assert.match(result.content[0].text, /Shopping list "Groceries" \(1 items\)/);
      const added = await shopping({ action: 'add_item', name: 'Eggs' });
      assert.match(added.content[0].text, /Successfully added "Eggs" to list "Groceries"/);
    });

    it('checks the connection without a list', async () => {
      await setUp();
      const result = await health({});
      assert.equal(result.isError, undefined, result.content[0].text);
      assert.match(result.content[0].text, /No default list is configured; lists: Groceries/);
    });

    it('keeps the selected list while another call lists the lists', async () => {
      lists([
        { identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] },
        { identifier: 'hardware', name: 'Hardware', timestamp: 1, items: [] },
      ]);
      await setUp();
      await shopping({ action: 'list_items', list_name: 'Hardware' });
      await shopping({ action: 'list_lists' });
      await health({});
      assert.equal(client.targetList?.name, 'Hardware');
    });
  });

  it('reports a failed update to an existing item', async () => {
    lists([{ identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [{ identifier: 'milk', listId: 'groceries', name: 'Milk', checked: false }] }]);
    standIn.respond = (request, res) => {
      if (request.url !== '/data/shopping-lists/update') return false;
      res.statusCode = 500;
      res.end();
      return true;
    };
    try {
      const client = await signedInClient();
      await client.connect();
      await assert.rejects(() => client.addItem('Milk', 2), /Failed to add item "Milk"/);
    } finally {
      standIn.respond = null;
    }
  });

  it('assigns a store whose name differs only in case', async () => {
    standIn.userData.shoppingListsResponse.listResponses = [
      { listId: 'groceries', isFullSync: true, stores: [{ identifier: 's-costco', listId: 'groceries', name: 'Costco' }] },
    ];
    standIn.requests = [];
    const client = await signedInClient();
    const { server, handlers } = createMockServer();
    registerShopping(server, () => Promise.resolve(client));
    const result = await handlers.shopping({ action: 'add_item', name: 'Milk', store_name: 'costco' });
    assert.equal(result.isError, undefined, result.content[0].text);
    const ops = standIn.requests
      .filter(r => r.url === '/data/shopping-lists/update')
      .flatMap(r => pb.PBListOperationList.decode(formPart(r.body, 'operations')).operations);
    assert.ok(ops.some(op => op.metadata.handlerId === 'add-list-item-store-id'), ops.map(op => op.metadata.handlerId).join());
  });

  it('imports a recipe whose page gives ISO 8601 times', async () => {
    const page = http.createServer((req, res) => res.end(`<script type="application/ld+json">${JSON.stringify({
      '@type': 'Recipe', name: 'Soup', recipeIngredient: ['1 onion'], recipeInstructions: ['Simmer it all'], prepTime: 'PT15M30S', cookTime: 'P1DT2H',
    })}</script>`));
    await new Promise((resolve) => page.listen(0, '127.0.0.1', resolve));
    standIn.requests = [];
    try {
      const client = await signedInClient();
      const result = await client.importRecipeFromUrl(`http://127.0.0.1:${page.address().port}/soup`);
      assert.equal(result.method, 'normalizer');
      const [op] = standIn.requests
        .filter(r => r.url === '/data/user-recipe-data/update')
        .flatMap(r => pb.PBRecipeOperationList.decode(formPart(r.body, 'operations')).operations);
      assert.equal(op.recipe.prepTime, 15 * 60 + 30);
      assert.equal(op.recipe.cookTime, 26 * 60 * 60);
    } finally {
      page.close();
    }
  });

  it('sends no meal plan event for a date that is not YYYY-MM-DD', async () => {
    standIn.requests = [];
    const client = await signedInClient();
    for (const date of ['next friday', '2026-02-30', '2026-1-5']) {
      await assert.rejects(() => client.createMealPlanEvent({ date, title: 'Soup' }), /Invalid date/);
    }
    assert.equal(standIn.requests.filter(r => r.url === '/data/meal-planning-calendar/update').length, 0);
  });

  it('finds a recipe added since the last read when creating a collection', async () => {
    const recipeData = standIn.userData.recipeDataResponse;
    recipeData.recipes = [{ identifier: 'r-pie', name: 'Pie' }];
    try {
      const client = await signedInClient();
      await client.client.getRecipes();
      recipeData.recipes = [...recipeData.recipes, { identifier: 'r-cake', name: 'Cake' }];
      const result = await client.createRecipeCollection('Desserts', ['Cake']);
      assert.deepEqual(result.notFound, []);
    } finally {
      recipeData.recipes = [];
    }
  });
});
