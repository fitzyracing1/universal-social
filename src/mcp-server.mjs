#!/usr/bin/env node
// MCP server over STDIO ONLY. It never opens a network port: the client
// (Grok Bot or any MCP host) starts this process and talks JSON-RPC 2.0 over
// stdin/stdout, one message per line. Logs go to stderr.
import { createInterface } from 'node:readline';
import { COMMANDS, createContext, runCommand } from './commands.mjs';

const PROTOCOL = '2025-06-18';
const SERVER_INFO = { name: 'universal-social', version: '0.1.0' };

export function createHandler(ctx) {
  return async function handle(msg) {
    const { id, method, params } = msg;
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (id === undefined || id === null) return null; // notification
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: params?.protocolVersion || PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: 'Local, site-less social network ranked by the X algorithm. Read-only adapters pull posts in; the only public output is X, and only through queue_for_x -> approve_post. Never call approve_post without the account owner\'s explicit approval of that exact text.',
        });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: COMMANDS.map((c) => ({ name: c.name, description: c.description, inputSchema: c.inputSchema })) });
      case 'tools/call': {
        try {
          const out = await runCommand(ctx, params?.name, params?.arguments || {});
          return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: Array.isArray(out) ? { items: out } : out, isError: false });
        } catch (err) {
          return reply({ content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true });
        }
      }
      default:
        return fail(-32601, `method not found: ${method}`);
    }
  };
}

export function serve({ input = process.stdin, output = process.stdout, ctx = createContext() } = {}) {
  const handle = createHandler(ctx);
  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n'); return; }
    const res = await handle(msg);
    if (res) output.write(JSON.stringify(res) + '\n');
  });
  return rl;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.stderr.write('universal-social MCP server on stdio (no network listener)\n');
  serve();
}
