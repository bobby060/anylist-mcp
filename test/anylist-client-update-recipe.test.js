import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import AnyListClient from '../src/anylist-client.js';

// updateRecipe on an AnyListClient whose anylist-js client holds two recipes
// whose names differ only in case, recording what it saves.
function clientWith(recipes) {
  const saved = [];
  const client = new AnyListClient();
  client.client = {
    getRecipes: async () => recipes,
    createRecipe: async (fields) => ({ ...fields, save: async () => saved.push(fields) }),
  };
  return { client, saved };
}

const recipe = (identifier, name) => ({ identifier, name, ingredients: [], preparationSteps: [] });

describe('AnyListClient.updateRecipe', () => {
  it('keeps the name of a recipe whose name differs from another only in case', async () => {
    const { client, saved } = clientWith([recipe('r-upper', 'Pasta'), recipe('r-lower', 'pasta')]);
    await client.updateRecipe('r-lower', { name: 'pasta', note: 'new' });
    assert.equal(saved[0].identifier, 'r-lower');
    assert.equal(saved[0].note, 'new');
  });

  it('refuses a rename onto another recipe\'s name', async () => {
    const { client, saved } = clientWith([recipe('r-upper', 'Pasta'), recipe('r-lower', 'pasta')]);
    await assert.rejects(client.updateRecipe('r-lower', { name: 'PASTA' }), /a recipe with that name already exists/);
    assert.equal(saved.length, 0);
  });
});
