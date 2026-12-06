#!/usr/bin/env node
// CLI mirror of the MCP tools:  universal-social <command> [--arg value ...]
//   universal-social help
//   universal-social rank_feed --limit 5
//   universal-social why_this --post_id local:...
import { COMMANDS, COMMAND_MAP, createContext, runCommand } from './commands.mjs';

export function parseArgs(argv) {
  const [name, ...rest] = argv;
  const args = {};
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (!t.startsWith('--')) throw new Error(`unexpected argument "${t}" (use --name value)`);
    const [k, inline] = t.slice(2).split(/=(.*)/s);
    const key = k.replace(/-/g, '_');
    let v = inline !== undefined ? inline : (rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : 'true');
    const schema = COMMAND_MAP.get(name)?.inputSchema.properties[key];
    if (schema?.type === 'number') v = Number(v);
    if (schema?.type === 'boolean') v = v === 'true' || v === '1' || v === 'yes';
    args[key] = v;
  }
  return { name, args };
}

function help() {
  const lines = ['universal-social <command> [--arg value]', '', 'Commands:'];
  for (const c of COMMANDS) {
    const props = Object.keys(c.inputSchema.properties).map((p) => (c.inputSchema.required?.includes(p) ? `--${p}` : `[--${p}]`)).join(' ');
    lines.push(`  ${c.name} ${props}`, `      ${c.description}`);
  }
  return lines.join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || ['help', '--help', '-h'].includes(argv[0])) { console.log(help()); return; }
  const { name, args } = parseArgs(argv);
  const ctx = createContext();
  const out = await runCommand(ctx, name, args);
  console.log(JSON.stringify(out, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
