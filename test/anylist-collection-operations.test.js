import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import AnyListClient from '../src/anylist-client.js';
import { AnyList, pb, formPart, startAnyListStandIn } from './anylist-stand-in.js';

// Checks the operations AnyListClient sends to add recipes to, or remove them
// from, a collection. AnyList's server adds or removes exactly the recipe IDs
// each operation carries, so every operation must carry only the recipe being
// changed. Sending the collection's full list on a remove would empty it.
describe('AnyListClient collection membership operations', () => {
  let standIn;
  let client;

  before(async () => { standIn = await startAnyListStandIn(); });
  after(() => standIn.close());

  beforeEach(() => {
    standIn.requests = [];
    standIn.userData = {
      mealPlanningCalendarResponse: { calendarId: 'cal-1' },
      recipeDataResponse: {
        recipeDataId: 'data-1',
        timestamp: 1,
        recipes: [
          { identifier: 'r-pasta', name: 'Pasta' },
          { identifier: 'r-salad', name: 'Salad' },
          { identifier: 'r-soup', name: 'Soup' },
        ],
        recipeCollections: [
          { identifier: 'c-1', name: 'Weeknight', timestamp: 1, recipeIds: ['r-pasta', 'r-soup'] },
        ],
      },
    };
    // A real anylist-js client, signed in as user-1, without saved files.
    const anyList = standIn.attach(new AnyList({ email: 'x', password: 'x', credentialsFile: null, userDataFile: null }));
    anyList.uid = 'user-1';
    anyList.clientId = 'test-client';
    anyList.accessToken = 'test-token';
    client = new AnyListClient();
    client.client = anyList;
  });

  const posts = () => standIn.requests.filter(r => r.url === '/data/user-recipe-data/update');
  const sentOperations = (post) => pb.PBRecipeOperationList.decode(formPart(post.body, 'operations')).operations;

  it('adds with one operation per recipe, each carrying only that recipe', async () => {
    const result = await client.addRecipesToCollection('weeknight', ['Salad', 'Pasta', 'Missing']);
    assert.deepEqual(result, { name: 'Weeknight', changed: ['Salad'], unchanged: ['Pasta'], notFound: ['Missing'] });
    assert.equal(posts().length, 1);
    const ops = sentOperations(posts()[0]);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].metadata.handlerId, 'add-recipes-to-collection');
    assert.equal(ops[0].metadata.userId, 'user-1');
    assert.equal(ops[0].recipeDataId, 'data-1');
    assert.equal(ops[0].recipeCollection.identifier, 'c-1');
    assert.equal(ops[0].recipeCollection.name, 'Weeknight');
    assert.deepEqual(ops[0].recipeCollection.recipeIds, ['r-salad']);
  });

  it('removes without sending the recipes that should stay', async () => {
    const result = await client.removeRecipesFromCollection('Weeknight', ['Pasta', 'Soup', 'Salad']);
    assert.deepEqual(result.changed, ['Pasta', 'Soup']);
    assert.deepEqual(result.unchanged, ['Salad']);
    const ops = sentOperations(posts()[0]);
    assert.deepEqual(ops.map(op => op.metadata.handlerId), ['remove-recipes-from-collection', 'remove-recipes-from-collection']);
    assert.deepEqual(ops.map(op => op.recipeCollection.recipeIds), [['r-pasta'], ['r-soup']]);
    assert.notEqual(ops[0].metadata.operationId, ops[1].metadata.operationId);
  });

  it('reads the account once per change', async () => {
    await client.addRecipesToCollection('Weeknight', ['Salad']);
    assert.equal(standIn.requests.filter(r => r.url === '/data/user-data/get').length, 1);
  });

  it('sends nothing when no recipe changes', async () => {
    const result = await client.addRecipesToCollection('Weeknight', ['Pasta', 'pasta']);
    assert.deepEqual(result.unchanged, ['Pasta', 'Pasta']);
    assert.equal(posts().length, 0);
  });

  it('throws when the collection does not exist', async () => {
    await assert.rejects(() => client.removeRecipesFromCollection('Nope', ['Pasta']), /Recipe collection "Nope" not found/);
    assert.equal(posts().length, 0);
  });

  it('throws, sending nothing, when two collections share the name', async () => {
    standIn.userData.recipeDataResponse.recipeCollections.push({ identifier: 'c-2', name: 'weeknight', timestamp: 1, recipeIds: [] });
    await assert.rejects(() => client.addRecipesToCollection('Weeknight', ['Salad']), /Multiple recipe collections named "Weeknight" \(2\)/);
    assert.equal(posts().length, 0);
  });

  it('throws, sending nothing, when two recipes share a name', async () => {
    standIn.userData.recipeDataResponse.recipes.push({ identifier: 'r-pasta-2', name: 'pasta' });
    await assert.rejects(() => client.removeRecipesFromCollection('Weeknight', ['Soup', 'Pasta']), /Multiple recipes named "Pasta" \(2\)/);
    assert.equal(posts().length, 0);
  });
});
