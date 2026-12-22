import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import AnyListClient from '../src/anylist-client.js';

describe('AnyListClient getItems stores', () => {
  const client = new AnyListClient();
  const getItem = async (storeIds) => {
    const [item] = await client.getItems({
      stores: [
        { identifier: 'k', name: 'Kroger' },
        { identifier: 'm', name: 'Meijer' },
        { identifier: 'w', name: 'Walmart' },
      ],
      items: [{ name: 'Milk', checked: false, storeIds }],
    });
    return item;
  };

  it('returns every store, and the first one as store', async () => {
    const item = await getItem(['k', 'm', 'w']);
    assert.deepEqual(item.stores, ['Kroger', 'Meijer', 'Walmart']);
    assert.equal(item.store, 'Kroger');
  });

  it('returns no stores for an untagged item', async () => {
    const item = await getItem([]);
    assert.deepEqual(item.stores, []);
    assert.equal(item.store, null);
  });

  it('skips store IDs that are not on the list', async () => {
    const item = await getItem(['deleted', 'm']);
    assert.deepEqual(item.stores, ['Meijer']);
    assert.equal(item.store, 'Meijer');
  });
});
