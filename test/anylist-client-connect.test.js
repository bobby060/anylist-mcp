import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import AnyListClient from '../src/anylist-client.js';

// Minimal stand-in for the anylist-js client. Like the real one, every
// getLists() call fetches from the server and builds brand-new List objects.
function makeFakeAnyList(initialItemNames) {
  const fake = {
    serverItems: [...initialItemNames],
    serverListNames: ['Shopping List', 'To Sell/Donate'],
    fetches: 0,
    lists: [],
    async getLists() {
      fake.fetches++;
      fake.lists = fake.serverListNames.map(name => ({
        name,
        identifier: `id-${name}`,
        stores: [],
        items: name === 'Shopping List'
          ? fake.serverItems.map(n => ({ name: n, checked: false, storeIds: [] }))
          : [],
      }));
      return fake.lists;
    },
    getListByName(name) {
      return fake.lists.find(l => l.name === name);
    },
  };
  return fake;
}

async function connectedClient(initialItemNames) {
  const fake = makeFakeAnyList(initialItemNames);
  await fake.getLists(); // what _authenticate does at login
  const client = new AnyListClient({ username: 'u', password: 'p', defaultListName: 'Shopping List' });
  client.client = fake;
  return { client, fake };
}

const names = items => items.map(i => i.name);

describe('AnyListClient.connect freshness', () => {
  let saved;
  beforeEach(() => { saved = process.env.ANYLIST_LIST_NAME; delete process.env.ANYLIST_LIST_NAME; });
  afterEach(() => {
    if (saved === undefined) delete process.env.ANYLIST_LIST_NAME;
    else process.env.ANYLIST_LIST_NAME = saved;
  });

  it('sees items added elsewhere after the list was first selected', async () => {
    const { client, fake } = await connectedClient(['Bread']);
    await client.connect();
    assert.deepEqual(names(await client.getItems()), ['Bread']);

    fake.serverItems.push('Eggs'); // e.g. added in the AnyList app

    await client.connect();
    assert.deepEqual(names(await client.getItems()), ['Bread', 'Eggs']);
  });

  it('sees items removed elsewhere', async () => {
    const { client, fake } = await connectedClient(['Bread', 'Eggs']);
    await client.connect();

    fake.serverItems = ['Eggs'];

    await client.connect();
    assert.deepEqual(names(await client.getItems()), ['Eggs']);
  });

  it('re-selects the list object after the lists are rebuilt', async () => {
    const { client, fake } = await connectedClient(['Bread']);
    await client.connect();

    await client.connect();
    assert.equal(client.targetList, fake.getListByName('Shopping List'));
  });

  it('fetches once per connect when already logged in', async () => {
    const { client, fake } = await connectedClient(['Bread']);
    const before = fake.fetches;
    await client.connect();
    await client.connect();
    assert.equal(fake.fetches - before, 2);
  });

  it('reports a list that was deleted elsewhere', async () => {
    const { client, fake } = await connectedClient(['Bread']);
    await client.connect('To Sell/Donate');

    fake.serverListNames = ['Shopping List'];

    await assert.rejects(() => client.connect('To Sell/Donate'), /List "To Sell\/Donate" not found/);
  });

  it('switches lists', async () => {
    const { client } = await connectedClient(['Bread']);
    await client.connect('To Sell/Donate');
    assert.equal(client.targetList.name, 'To Sell/Donate');
    await client.connect('Shopping List');
    assert.equal(client.targetList.name, 'Shopping List');
  });
});
