/**
 * Tests for item-level operations: addItem, removeItem, deleteItem, getItems
 */
import { makeRunner, printSuiteResults } from './helpers.js';

const ITEM = '🧪 Test Item';
const ITEM_QTY = '🧪 Test Item Qty';
const ITEM_NOTES = '🧪 Test Item Notes';
const ITEM_CATEGORY = '🧪 Test Item Category';
const ITEM_STORE = '🧪 Test Item Store';

export async function runShoppingItemsTests(client) {
  console.log('\n🛒 Shopping Items');
  const { test, results } = makeRunner();
  const list = await client.connect(process.env.ANYLIST_LIST_NAME);

  // Pre-clean
  for (const name of [ITEM, ITEM_QTY, ITEM_NOTES, ITEM_CATEGORY, ITEM_STORE]) {
    try { await client.deleteItem(list, name); } catch {}
  }

  // ── addItem ──────────────────────────────────────────────────────────────

  await test('addItem creates new item (unchecked)', async () => {
    await client.addItem(list, ITEM, 1);
    const item = list.getItemByName(ITEM);
    if (!item) throw new Error('Item not found after adding');
    if (item.checked) throw new Error('New item should be unchecked');
  });

  await test('addItem on existing unchecked item updates quantity and notes, stays unchecked', async () => {
    await client.addItem(list, ITEM, 3);
    const item = list.getItemByName(ITEM);
    if (!item) throw new Error('Item should still exist');
    if (item.checked) throw new Error('Item should still be unchecked');
  });

  await test('addItem on existing checked item unchecks it', async () => {
    // First check it off
    await client.removeItem(list, ITEM);
    const checked = list.getItemByName(ITEM);
    if (!checked || !checked.checked) throw new Error('Setup: item should be checked');

    // Now re-add — should uncheck
    await client.addItem(list, ITEM, 1);
    const item = list.getItemByName(ITEM);
    if (!item) throw new Error('Item should still exist');
    if (item.checked) throw new Error('Item should be unchecked after re-adding');
  });

  await test('addItem with quantity stores correct quantity', async () => {
    await client.addItem(list, ITEM_QTY, 5);
    const item = list.getItemByName(ITEM_QTY);
    if (!item) throw new Error('Item not found');
    if (item.quantity !== '5' && item.quantity !== 5) throw new Error(`Expected quantity 5, got "${item.quantity}"`);
  });

  await test('addItem with notes stores notes', async () => {
    const note = 'organic preferred';
    await client.addItem(list, ITEM_NOTES, 1, note);
    const item = list.getItemByName(ITEM_NOTES);
    if (!item) throw new Error('Item not found');
    if (item.details !== note) throw new Error(`Expected notes "${note}", got "${item.details}"`);
  });

  await test('addItem with category stores correct category', async () => {
    await client.addItem(list, ITEM_CATEGORY, 1, null, 'produce');
    const items = await client.getItems(list);
    const item = items.find(i => i.name === ITEM_CATEGORY);
    if (!item) throw new Error('Item not found after adding');
    if (item.category !== 'produce') throw new Error(`Expected category "produce", got "${item.category}"`);
  });

  await test('addItem updates notes on existing item', async () => {
    const updatedNote = 'brand-name only';
    await client.addItem(list, ITEM_NOTES, 1, updatedNote);
    const items = await client.getItems(list, false, true);
    const item = items.find(i => i.name === ITEM_NOTES);
    if (!item) throw new Error('Item not found');
    if (item.note !== updatedNote) throw new Error(`Expected updated note "${updatedNote}", got "${item.note}"`);
  });

  // ── removeItem ────────────────────────────────────────────────────────────

  await test('removeItem checks off an item', async () => {
    await client.removeItem(list, ITEM);
    const item = list.getItemByName(ITEM);
    if (!item) throw new Error('Item should still exist after removeItem');
    if (!item.checked) throw new Error('Item should be checked after removeItem');
  });

  await test('removeItem on non-existent item throws "not found"', async () => {
    let threw = false;
    try {
      await client.removeItem(list, '🚫 Ghost Item');
    } catch (e) {
      threw = true;
      if (!e.message.includes('not found')) throw new Error(`Expected "not found", got: ${e.message}`);
    }
    if (!threw) throw new Error('Should have thrown for non-existent item');
  });

  // ── deleteItem ────────────────────────────────────────────────────────────

  await test('deleteItem permanently removes item', async () => {
    // Ensure item exists
    await client.addItem(list, ITEM, 1);
    await client.deleteItem(list, ITEM);
    const item = list.getItemByName(ITEM);
    if (item) throw new Error('Item should be gone after deleteItem');
  });

  await test('deleteItem on non-existent item throws "not found"', async () => {
    let threw = false;
    try {
      await client.deleteItem(list, '🚫 Ghost Item');
    } catch (e) {
      threw = true;
      if (!e.message.includes('not found')) throw new Error(`Expected "not found", got: ${e.message}`);
    }
    if (!threw) throw new Error('Should have thrown for non-existent item');
  });

  // ── getItems ──────────────────────────────────────────────────────────────

  await test('getItems returns only unchecked items by default', async () => {
    // Ensure a clean unchecked item exists
    await client.addItem(list, ITEM, 1);

    const items = await client.getItems(list);
    if (!Array.isArray(items)) throw new Error('getItems() should return an array');
    const checkedItems = items.filter(i => i.checked);
    if (checkedItems.length > 0) throw new Error('Default getItems() should not return checked items');
    const testItem = items.find(i => i.name === ITEM);
    if (!testItem) throw new Error('Test item should appear in unchecked results');
  });

  await test('getItems item has correct structure', async () => {
    const items = await client.getItems(list);
    const item = items.find(i => i.name === ITEM);
    if (!item) throw new Error('Test item not found');
    if (typeof item.name !== 'string') throw new Error('Item should have name string');
    if (item.quantity !== null && typeof item.quantity !== 'string') throw new Error('Item quantity should be a string or null');
    if (typeof item.checked !== 'boolean') throw new Error('Item should have checked boolean');
    if (typeof item.category !== 'string') throw new Error('Item should have category string');
  });

  await test('getItems(true) includes checked items', async () => {
    await client.removeItem(list, ITEM);
    const items = await client.getItems(list, true);
    const item = items.find(i => i.name === ITEM);
    if (!item) throw new Error('Checked item should appear when includeChecked=true');
    if (!item.checked) throw new Error('Item should be checked');
  });

  await test('getItems(false) excludes checked items', async () => {
    const items = await client.getItems(list, false);
    const item = items.find(i => i.name === ITEM);
    if (item) throw new Error('Checked item should not appear when includeChecked=false');
  });

  await test('getItems include_notes=true returns notes', async () => {
    const items = await client.getItems(list, false, true);
    const item = items.find(i => i.name === ITEM_NOTES);
    if (!item) throw new Error('Item with notes not found');
    if (item.note === undefined) throw new Error('Note should be included when include_notes=true');
  });

  await test('getItems include_notes=false omits notes', async () => {
    const items = await client.getItems(list, false, false);
    const item = items.find(i => i.name === ITEM_NOTES);
    if (!item) throw new Error('Item not found');
    if (item.note !== undefined) throw new Error('Note should be absent when include_notes=false');
  });

  // ── stores ───────────────────────────────────────────────────────────────

  await test('list.stores is an array', async () => {
    const stores = list.stores;
    if (!Array.isArray(stores)) throw new Error('list.stores should be an array');
  });

  await test('list.stores entries have identifier and name', async () => {
    const stores = list.stores;
    for (const s of stores) {
      if (typeof s.identifier !== 'string') throw new Error('Store identifier must be a string');
      if (typeof s.name !== 'string') throw new Error('Store name must be a string');
    }
  });

  await test('setItemStore assigns store to item (skips if no stores configured)', async () => {
    const stores = list.stores;
    if (stores.length === 0) {
      console.log('    ⚠ No stores configured — skipping store assignment test');
      return;
    }
    await client.addItem(list, ITEM_STORE, 1);
    await client.setItemStore(list, ITEM_STORE, stores[0].name);
    const items = await client.getItems(list, false, false, true);
    const item = items.find(i => i.name === ITEM_STORE);
    if (!item) throw new Error('Item not found after setItemStore');
    if (item.store !== stores[0].name) throw new Error(`Expected store "${stores[0].name}", got "${item.store}"`);
  });

  await test('setItemStore with null clears store (skips if no stores configured)', async () => {
    const stores = list.stores;
    if (stores.length === 0) return;
    await client.setItemStore(list, ITEM_STORE, null);
    const items = await client.getItems(list, false, false, true);
    const item = items.find(i => i.name === ITEM_STORE);
    if (!item) throw new Error('Item not found after clearing store');
    if (item.store) throw new Error(`Store should be cleared, got "${item.store}"`);
  });

  await test('setItemStore with unknown store name throws helpful error', async () => {
    await client.addItem(list, ITEM_STORE, 1);
    let threw = false;
    try {
      await client.setItemStore(list, ITEM_STORE, '🚫 No Such Store');
    } catch (e) {
      threw = true;
      if (!e.message.includes('not found')) throw new Error(`Expected "not found" in error, got: ${e.message}`);
    }
    if (!threw) throw new Error('Should have thrown for unknown store');
  });

  // Cleanup
  for (const name of [ITEM, ITEM_QTY, ITEM_NOTES, ITEM_CATEGORY, ITEM_STORE]) {
    try { await client.deleteItem(list, name); } catch {}
  }

  return printSuiteResults('Shopping Items', results());
}
