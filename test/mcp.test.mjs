import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function rpc(child) {
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      waiting.get(msg.id)?.(msg); waiting.delete(msg.id);
    }
  });
  let n = 0;
  return (method, params) => new Promise((res) => { const id = ++n; waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
}

test('MCP server speaks JSON-RPC over stdio: initialize, tools/list, tools/call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'us-mcp-'));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/mcp-server.mjs'], { env: { ...process.env, US_DB_PATH: join(dir, 'db.sqlite') }, stdio: ['pipe', 'pipe', 'pipe'] });
  const call = rpc(child);
  try {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'universal-social');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const tools = await call('tools/list', {});
    const names = tools.result.tools.map((t) => t.name);
    for (const n of ['ingest', 'rank_feed', 'why_this', 'algo_changelog', 'algo_compare', 'compose_post', 'queue_for_x', 'list_queue', 'approve_post', 'reject_post']) assert.ok(names.includes(n), n);
    await call('tools/call', { name: 'seed_demo', arguments: {} });
    const feed = await call('tools/call', { name: 'rank_feed', arguments: { limit: 3 } });
    assert.equal(feed.result.isError, false);
    assert.equal(feed.result.structuredContent.feed.length, 3);
    const bad = await call('tools/call', { name: 'approve_post', arguments: { id: 42, approved_by: 'x' } });
    assert.equal(bad.result.isError, true);
    assert.equal((await call('nope', {})).error.code, -32601);
  } finally { child.kill(); }
});

test('no network listener anywhere in the source (no site by design)', () => {
  const files = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); e.isDirectory() ? walk(p) : p.endsWith('.mjs') && files.push(p); } };
  walk('src');
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /createServer|\.listen\(|node:http['"]|node:https['"]|node:net['"]|node:dgram['"]|WebSocketServer/, f);
  }
});
