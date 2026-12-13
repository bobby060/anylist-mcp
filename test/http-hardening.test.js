import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// db.js reads DATA_DIR at import time, so set it before loading the router.
const dataDir = mkdtempSync(path.join(tmpdir(), 'anylist-mcp-hardening-'));
process.env.DATA_DIR = dataDir;

const { default: express } = await import('express');
const { requireBearerToken } = await import('../src/http/auth/oauth.js');

describe('requireBearerToken', () => {
  let server;
  let base;

  before(async () => {
    const app = express();
    app.post('/mcp', requireBearerToken, (_req, res) => res.end());
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('logs no part of a non-Bearer Authorization header', async () => {
    const logged = [];
    const log = console.log;
    console.log = (...args) => logged.push(args.join(' '));
    try {
      for (const authorization of ['Basic c2VjcmV0OnBhc3N3b3Jk', 'bm9zcGFjZXNlY3JldA']) {
        const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization } });
        assert.equal(res.status, 401);
      }
    } finally {
      console.log = log;
    }
    const output = logged.join('\n');
    assert.match(output, /auth=non-bearer/);
    assert.ok(!output.includes('c2VjcmV0'));
    assert.ok(!output.includes('bm9zcGFjZXNlY3JldA'));
  });
});

describe('HTTP server startup', () => {
  it('exits when SERVER_SECRET_KEY is not hex', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'anylist-mcp-http-'));
    writeFileSync(path.join(dir, 'allowed-emails.txt'), 'a@example.com\n');
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/http/index.js', import.meta.url))], {
      cwd: dir, // no .env from the repo
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        PORT: '0',
        DATA_DIR: dir,
        ALLOWED_EMAILS_FILE: path.join(dir, 'allowed-emails.txt'),
        SERVER_SECRET_KEY: 'zz'.repeat(32),
        SESSION_SECRET: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    // A server that starts instead of exiting is killed, failing the test.
    const timer = setTimeout(() => child.kill(), 5000);
    const code = await new Promise((resolve) => child.on('exit', resolve));
    clearTimeout(timer);
    rmSync(dir, { recursive: true, force: true });
    assert.equal(code, 1);
    assert.match(stderr, /SERVER_SECRET_KEY must be a 64-character hex string/);
  });
});
