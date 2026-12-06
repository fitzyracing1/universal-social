import { createContext } from '../src/commands.mjs';
export function testCtx({ env = {}, fetch, now = Date.parse('2026-12-06T10:00:00Z') } = {}) {
  let t = now;
  return createContext({ dbPath: ':memory:', env, fetch: fetch || (async () => { throw new Error('network disabled in tests'); }), now: () => (t += 1000) });
}
export function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [match, body, status = 200] of routes) {
      if (String(url).includes(match)) return { ok: status < 400, status, json: async () => body };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  fn.calls = calls;
  return fn;
}
