import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import AnyListClient from '../src/anylist-client.js';

describe('AnyListClient defaultListName', () => {
  let saved;

  beforeEach(() => {
    saved = process.env.ANYLIST_LIST_NAME;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.ANYLIST_LIST_NAME;
    else process.env.ANYLIST_LIST_NAME = saved;
  });

  it('falls back to ANYLIST_LIST_NAME when no default is passed (stdio mode)', () => {
    process.env.ANYLIST_LIST_NAME = 'Shopping List';
    const client = new AnyListClient();
    assert.equal(client.defaultListName, 'Shopping List');
  });

  it('prefers an explicitly passed default over ANYLIST_LIST_NAME', () => {
    process.env.ANYLIST_LIST_NAME = 'Shopping List';
    const client = new AnyListClient({ defaultListName: 'Groceries' });
    assert.equal(client.defaultListName, 'Groceries');
  });

  it('is null when neither is set', () => {
    delete process.env.ANYLIST_LIST_NAME;
    const client = new AnyListClient();
    assert.equal(client.defaultListName, null);
  });

  it('treats an empty ANYLIST_LIST_NAME as unset', () => {
    process.env.ANYLIST_LIST_NAME = '';
    const client = new AnyListClient();
    assert.equal(client.defaultListName, null);
  });
});
