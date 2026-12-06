// Every capability, defined once. The MCP server (src/mcp-server.mjs) and the
// CLI (src/cli.mjs) both expose exactly this list. Nothing here opens a
// network port; the only outbound calls are read-only adapter fetches, and
// X posting from approve_post.
import { openDb, logAction, verifyLog, getSetting, setSetting, upsertPost, allPosts, getPost, viewerContext } from './db.mjs';
import { loadVersions, getVersion, toWeights } from './ranking/weights.mjs';
import { rankFeed, explain, compareVersions, DEFAULT_MAX_AGE_HOURS } from './ranking/pipeline.mjs';
import { describeAdapters, getAdapter } from './adapters/index.mjs';
import { makeLocalPost } from './adapters/local.mjs';
import { composeForX, composeChangelog, xLength } from './publisher/compose.mjs';
import { publishToX, publisherStatus } from './publisher/x.mjs';
import { seedDemo } from './seed.mjs';

export function createContext({ dbPath, env = process.env, fetch = globalThis.fetch, now = () => Date.now() } = {}) {
  return { db: openDb(dbPath), env, fetch, now };
}

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

export function ownerHandle(ctx) { return getSetting(ctx.db, 'owner', ctx.env.US_OWNER || 'me'); }

function user(ctx, handle) {
  const h = String(handle || ownerHandle(ctx)).replace(/^@/, '').toLowerCase();
  const u = ctx.db.prepare('SELECT * FROM users WHERE handle = ?').get(h);
  if (!u) throw new Error(`no local user @${h}. Run seed_demo or create_user first.`);
  return u;
}

function ensureOwner(ctx) {
  const h = ownerHandle(ctx);
  if (!ctx.db.prepare('SELECT 1 FROM users WHERE handle = ?').get(h)) {
    ctx.db.prepare('INSERT INTO users (key, handle, name, created_at) VALUES (?, ?, ?, ?)').run(`local:${h}`, h, h, ctx.now());
  }
  return user(ctx, h);
}

function resolveAuthorKey(ctx, target) {
  const t = String(target).replace(/^@/, '');
  if (/^(local|bsky|mastodon):/.test(t)) return t;
  const u = ctx.db.prepare('SELECT key FROM users WHERE handle = ?').get(t.toLowerCase());
  if (u) return u.key;
  const p = ctx.db.prepare('SELECT author_key FROM posts WHERE author_handle = ? OR author_handle = ? LIMIT 1').get(t, `${t}@bluesky`);
  if (p) return p.author_key;
  throw new Error(`unknown account "${target}". Use a local handle, an imported handle, or an author key like bsky:did:plc:...`);
}

function requirePost(ctx, id) {
  const p = getPost(ctx.db, id);
  if (!p) throw new Error(`no post with id ${id}`);
  return p;
}

const pretty = (k) => k.replace(/^rust_home_mixer_/, '').replace(/_weight$/, '');

function weightsFor(ctx, ref) { return toWeights(getVersion(ref || getSetting(ctx.db, 'pinned_version', 'latest'))); }

function feedArgs(ctx, a) {
  const u = user(ctx, a.as);
  return { u, posts: allPosts(ctx.db), viewer: viewerContext(ctx.db, u.key), now: ctx.now(), maxAgeHours: a.max_age_hours ?? DEFAULT_MAX_AGE_HOURS };
}

const short = (p) => ({ id: p.id, source: p.source, author: p.authorHandle, text: p.text.length > 200 ? p.text.slice(0, 197) + '...' : p.text, url: p.url, counts: p.counts, repostedBy: p.repostedBy });

function queueItem(ctx, { kind, text, attribution, sourceUrl, sourcePostId }, actor) {
  if (xLength(text) > 280) throw new Error(`text is ${xLength(text)} characters; X allows 280`);
  const dupe = ctx.db.prepare("SELECT id FROM x_queue WHERE text = ? AND status IN ('pending','approved','posted')").get(text);
  if (dupe) throw new Error(`the same text is already in the queue as #${dupe.id}`);
  const r = ctx.db.prepare('INSERT INTO x_queue (kind, text, source_post_id, source_url, attribution, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(kind, text, sourcePostId ?? null, sourceUrl ?? null, attribution ?? null, ctx.now(), actor);
  const id = Number(r.lastInsertRowid);
  logAction(ctx.db, actor, 'queue_for_x', { id, kind, sourcePostId, sourceUrl }, ctx.now());
  return { queued: id, kind, status: 'pending', text, length: xLength(text), next: `Nothing is posted until approve_post is called for #${id}.` };
}

export const COMMANDS = [
  {
    name: 'status',
    description: 'Show the database path, owner, pinned x-algorithm version, X publisher mode, and counts.',
    inputSchema: obj({}),
    run(ctx) {
      const c = (t) => ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
      const v = getVersion(getSetting(ctx.db, 'pinned_version', 'latest'));
      return {
        db: ctx.db.location?.() ?? null, owner: ownerHandle(ctx),
        pinnedVersion: { short: v.short, date: v.date, url: v.url, pinned: getSetting(ctx.db, 'pinned_version', 'latest') },
        publisher: publisherStatus(ctx.env),
        counts: { users: c('users'), posts: c('posts'), queue: c('x_queue'), log: c('action_log') },
        network: 'no listening sockets: this process only talks over stdio',
      };
    },
  },
  {
    name: 'seed_demo',
    description: 'Create the owner account, three demo users, follows and sample posts (local only). Safe to run twice.',
    inputSchema: obj({}),
    run(ctx) { ensureOwner(ctx); return seedDemo(ctx, ownerHandle(ctx)); },
  },
  {
    name: 'create_user',
    description: 'Create a local account (no sign-up, no password; it exists only in this local DB).',
    inputSchema: obj({ handle: str('lowercase handle, letters/digits/_'), name: str('display name') }, ['handle']),
    run(ctx, a) {
      const h = String(a.handle).replace(/^@/, '').toLowerCase();
      if (!/^[a-z0-9_]{1,30}$/.test(h)) throw new Error('handle must be 1-30 of a-z, 0-9, _');
      ctx.db.prepare('INSERT INTO users (key, handle, name, created_at) VALUES (?, ?, ?, ?)').run(`local:${h}`, h, a.name || h, ctx.now());
      logAction(ctx.db, h, 'create_user', { handle: h }, ctx.now());
      return { created: h };
    },
  },
  {
    name: 'list_users',
    description: 'List local accounts.',
    inputSchema: obj({}),
    run(ctx) { return ctx.db.prepare('SELECT handle, name FROM users ORDER BY handle').all().map((u) => ({ ...u })); },
  },
  {
    name: 'list_adapters',
    description: 'List the network adapters (universal input layer), their status, and options.',
    inputSchema: obj({}),
    run() { return describeAdapters(); },
  },
  {
    name: 'ingest',
    description: 'Pull public posts in from another network through a read-only adapter (bluesky or mastodon) and store them locally so they can be ranked. Never posts anywhere.',
    inputSchema: obj({
      adapter: str('bluesky | mastodon'), actor: str('bluesky: handle or DID'), feed: str('bluesky: feed generator URI'),
      instance: str('mastodon: instance host, default mastodon.social'), tag: str('mastodon: hashtag'), account: str('mastodon: username'),
      limit: num('max posts'),
    }, ['adapter']),
    async run(ctx, a) {
      const ad = getAdapter(a.adapter);
      const { adapter, ...opts } = a;
      const posts = await ad.fetch(opts, { fetch: ctx.fetch });
      for (const p of posts) upsertPost(ctx.db, p, ctx.now());
      logAction(ctx.db, ownerHandle(ctx), 'ingest', { adapter, opts, count: posts.length }, ctx.now());
      return { adapter, imported: posts.length, sample: posts.slice(0, 5).map(short) };
    },
  },
  {
    name: 'compose_post',
    description: 'Write a native post (stored locally). Optionally also put it in the X approval queue; it is still not posted until approve_post.',
    inputSchema: obj({ text: str('post text'), as: str('local handle, default owner'), reply_to: str('post id to reply to'), queue_for_x: bool('also queue for X (pending approval)') }, ['text']),
    run(ctx, a) {
      ensureOwner(ctx);
      const u = user(ctx, a.as);
      if (a.reply_to) requirePost(ctx, a.reply_to);
      const p = makeLocalPost({ user: u, text: a.text, replyTo: a.reply_to || null, now: ctx.now() });
      upsertPost(ctx.db, p, ctx.now());
      logAction(ctx.db, u.handle, 'compose_post', { id: p.id, replyTo: p.replyTo }, ctx.now());
      const out = { posted_locally: p.id, author: u.handle };
      if (a.queue_for_x) out.x = queueItem(ctx, { ...composeForX(p, `local:${ownerHandle(ctx)}`), sourcePostId: p.id }, u.handle);
      return out;
    },
  },
  ...[['follow', 'Follow an account (local or imported) so its posts are in-network.'], ['unfollow', 'Stop following an account.'], ['mute', 'Mute an account (its posts are filtered out).']].map(([name, description]) => ({
    name, description,
    inputSchema: obj({ target: str('handle or author key'), as: str('local handle, default owner') }, ['target']),
    run(ctx, a) {
      const u = user(ctx, a.as);
      const key = resolveAuthorKey(ctx, a.target);
      if (name === 'follow') ctx.db.prepare('INSERT OR IGNORE INTO follows VALUES (?, ?)').run(u.key, key);
      if (name === 'unfollow') ctx.db.prepare('DELETE FROM follows WHERE follower = ? AND followee = ?').run(u.key, key);
      if (name === 'mute') ctx.db.prepare('INSERT OR IGNORE INTO mutes VALUES (?, ?)').run(u.key, key);
      logAction(ctx.db, u.handle, name, { target: key }, ctx.now());
      return { [name]: key, as: u.handle };
    },
  })),
  ...[['like', 'Like a post (local signal only).'], ['repost', 'Repost inside universal-social (local only; use queue_for_x to share on X).'], ['not_interested', 'Mark a post not interested (removes it and lowers that author).']].map(([name, description]) => ({
    name, description,
    inputSchema: obj({ post_id: str('post id'), as: str('local handle, default owner') }, ['post_id']),
    run(ctx, a) {
      const u = user(ctx, a.as);
      requirePost(ctx, a.post_id);
      if (name === 'like') ctx.db.prepare('INSERT OR IGNORE INTO likes VALUES (?, ?)').run(u.key, a.post_id);
      if (name === 'repost') ctx.db.prepare('INSERT OR IGNORE INTO reposts VALUES (?, ?, ?)').run(u.key, a.post_id, ctx.now());
      if (name === 'not_interested') ctx.db.prepare('INSERT OR IGNORE INTO not_interested VALUES (?, ?)').run(u.key, a.post_id);
      logAction(ctx.db, u.handle, name, { post: a.post_id }, ctx.now());
      return { [name]: a.post_id, as: u.handle };
    },
  })),
  {
    name: 'mute_word',
    description: 'Hide posts containing a word or phrase.',
    inputSchema: obj({ word: str('word or phrase'), as: str('local handle') }, ['word']),
    run(ctx, a) {
      const u = user(ctx, a.as);
      ctx.db.prepare('INSERT OR IGNORE INTO muted_words VALUES (?, ?)').run(u.key, a.word);
      logAction(ctx.db, u.handle, 'mute_word', { word: a.word }, ctx.now());
      return { muted_word: a.word };
    },
  },
  {
    name: 'thread',
    description: 'Show a post and its replies.',
    inputSchema: obj({ post_id: str('post id') }, ['post_id']),
    run(ctx, a) {
      const p = requirePost(ctx, a.post_id);
      const replies = allPosts(ctx.db).filter((r) => r.replyTo === p.id).sort((x, y) => x.createdAt - y.createdAt);
      return { post: short(p), replies: replies.map(short) };
    },
  },
  {
    name: 'rank_feed',
    description: 'Rank the For You feed for a user with the X algorithm weights (pinned version unless "version" is given). Returns ranked posts with scores.',
    inputSchema: obj({ as: str('local handle, default owner'), version: str('x-algorithm commit sha/short, or latest'), limit: num('default 20'), max_age_hours: num('age filter, default 720') }),
    run(ctx, a) {
      const { u, posts, viewer, now, maxAgeHours } = feedArgs(ctx, a);
      const w = weightsFor(ctx, a.version);
      const r = rankFeed({ posts, viewer, weights: w, now, limit: a.limit || 20, maxAgeHours });
      logAction(ctx.db, u.handle, 'rank_feed', { version: w.version, returned: r.items.length }, now);
      return { for: u.handle, version: w.version, versionDate: w.date, candidates: r.candidates, feed: r.items.map((i) => ({ rank: i.rank, score: Number(i.score.toFixed(6)), ...short(i.post) })) };
    },
  },
  {
    name: 'why_this',
    description: 'Explain why a post ranked where it did: source, each filter, every scoring head (prediction x weight), author-diversity and out-of-network multipliers, final rank.',
    inputSchema: obj({ post_id: str('post id'), as: str('local handle'), version: str('x-algorithm version'), max_age_hours: num('age filter, default 720') }, ['post_id']),
    run(ctx, a) {
      const { posts, viewer, now, maxAgeHours } = feedArgs(ctx, a);
      const w = weightsFor(ctx, a.version);
      const r = rankFeed({ posts, viewer, weights: w, now, limit: 1e9, maxAgeHours });
      return explain(r, a.post_id, w);
    },
  },
  {
    name: 'algo_versions',
    description: 'List the x-algorithm ranking versions this app knows (one per upstream commit that changed a ranking parameter).',
    inputSchema: obj({}),
    run(ctx) {
      const d = loadVersions();
      const pinned = getSetting(ctx.db, 'pinned_version', 'latest');
      return { synced: d.generated_at, source: d.source, license: d.source_license, pinned, versions: d.versions.map((v) => ({ short: v.short, date: v.date, changes: v.changes.length })) };
    },
  },
  {
    name: 'algo_changelog',
    description: 'Changelog of every x-algorithm ranking-parameter change (old -> new), with plain-English notes from fitzyracing1/x-algorithm-changelog where available.',
    inputSchema: obj({ limit: num('default 10') }),
    run(ctx, a) {
      return loadVersions().versions.slice(0, a.limit || 10).map((v) => ({
        version: v.short, date: v.date, url: v.url, note: v.note?.title || null,
        changes: v.changes.map((c) => ({ param: pretty(c.key), old: c.old, new: c.new })),
      }));
    },
  },
  {
    name: 'algo_compare',
    description: 'Rank the same feed under two x-algorithm versions and show how each post moved (old weights vs new weights).',
    inputSchema: obj({ from: str('older version sha'), to: str('newer version, default latest'), as: str('local handle'), limit: num('default 10'), max_age_hours: num('age filter, default 720') }, ['from']),
    run(ctx, a) {
      const { posts, viewer, now, maxAgeHours } = feedArgs(ctx, a);
      const from = toWeights(getVersion(a.from));
      const to = toWeights(getVersion(a.to || 'latest'));
      const versions = loadVersions().versions;
      const between = versions.filter((v) => v.date > from.date && v.date <= to.date);
      const weightDiff = {};
      for (const v of between.reverse()) for (const c of v.changes) weightDiff[pretty(c.key)] = { old: weightDiff[pretty(c.key)]?.old ?? c.old, new: c.new };
      return { ...compareVersions({ posts, viewer, from, to, now, limit: a.limit || 10, maxAgeHours }), weightDiff };
    },
  },
  {
    name: 'pin_version',
    description: 'Pin the x-algorithm version the feed ranks with ("latest" follows the newest synced version).',
    inputSchema: obj({ version: str('sha, short sha, or latest') }, ['version']),
    run(ctx, a) {
      const v = a.version === 'latest' ? 'latest' : getVersion(a.version).short;
      setSetting(ctx.db, 'pinned_version', v);
      logAction(ctx.db, ownerHandle(ctx), 'pin_version', { version: v }, ctx.now());
      return { pinned: v };
    },
  },
  {
    name: 'queue_for_x',
    description: 'Add a post to the X approval queue. Your own posts go out as written; posts from other people/networks become an attributed quote with a link to the original. Nothing is posted until approve_post.',
    inputSchema: obj({ post_id: str('post id to share'), text: str('or: new text from the owner') }),
    run(ctx, a) {
      ensureOwner(ctx);
      const owner = ownerHandle(ctx);
      if (a.text && a.post_id) throw new Error('give post_id or text, not both');
      if (a.text) return queueItem(ctx, { kind: 'original', text: String(a.text).trim() }, owner);
      if (!a.post_id) throw new Error('post_id or text is required');
      const p = requirePost(ctx, a.post_id);
      return queueItem(ctx, { ...composeForX(p, `local:${owner}`), sourcePostId: p.id }, owner);
    },
  },
  {
    name: 'queue_changelog',
    description: 'Queue an x-algorithm changelog entry as an X post (like @XAlgoChangelog). Still needs approve_post.',
    inputSchema: obj({ version: str('version sha, default latest') }),
    run(ctx, a) {
      const v = getVersion(a.version || 'latest');
      return queueItem(ctx, { ...composeChangelog(v, pretty) }, ownerHandle(ctx));
    },
  },
  {
    name: 'list_queue',
    description: 'List X queue items, optionally by status (pending, approved, rejected, posted, failed).',
    inputSchema: obj({ status: str('filter by status') }),
    run(ctx, a) {
      const rows = a.status ? ctx.db.prepare('SELECT * FROM x_queue WHERE status = ? ORDER BY id').all(a.status) : ctx.db.prepare('SELECT * FROM x_queue ORDER BY id').all();
      return rows.map((r) => ({ ...r }));
    },
  },
  {
    name: 'approve_post',
    description: 'Approve one queued item and publish it to X. Only call after the account owner explicitly approved this exact text. In dry-run mode (default) nothing is sent and the item stays approved; it is sent when approved again in live mode.',
    inputSchema: obj({ id: num('queue item id'), approved_by: str('who approved it, e.g. "Joshua in chat"') }, ['id', 'approved_by']),
    async run(ctx, a) {
      const item = ctx.db.prepare('SELECT * FROM x_queue WHERE id = ?').get(a.id);
      if (!item) throw new Error(`no queue item #${a.id}`);
      if (!['pending', 'approved', 'failed'].includes(item.status)) throw new Error(`item #${a.id} is ${item.status}; only pending, approved or failed items can be approved`);
      if (!String(a.approved_by || '').trim()) throw new Error('approved_by is required');
      const now = ctx.now();
      ctx.db.prepare("UPDATE x_queue SET status = 'approved', decided_at = ?, decided_by = ? WHERE id = ?").run(now, a.approved_by, a.id);
      logAction(ctx.db, a.approved_by, 'approve_post', { id: a.id }, now);
      try {
        const res = await publishToX(item.text, { env: ctx.env, fetch: ctx.fetch });
        if (res.dryRun) {
          logAction(ctx.db, 'publisher', 'dry_run', { id: a.id, request: res.request }, ctx.now());
          return { id: a.id, status: 'approved', dryRun: true, wouldSend: res.request, publisher: res.status, note: 'Dry run: nothing was posted. Set US_X_PUBLISH=live and the four X_* credentials, then approve again to send.' };
        }
        ctx.db.prepare("UPDATE x_queue SET status = 'posted', posted_at = ?, x_post_id = ?, error = NULL WHERE id = ?").run(ctx.now(), res.xPostId ?? null, a.id);
        logAction(ctx.db, 'publisher', 'posted_to_x', { id: a.id, xPostId: res.xPostId }, ctx.now());
        return { id: a.id, status: 'posted', xPostId: res.xPostId, url: res.xPostId ? `https://x.com/i/status/${res.xPostId}` : null };
      } catch (err) {
        ctx.db.prepare("UPDATE x_queue SET status = 'failed', error = ? WHERE id = ?").run(String(err.message).slice(0, 500), a.id);
        logAction(ctx.db, 'publisher', 'post_failed', { id: a.id, error: String(err.message).slice(0, 200) }, ctx.now());
        throw err;
      }
    },
  },
  {
    name: 'reject_post',
    description: 'Reject a queued item so it can never be posted.',
    inputSchema: obj({ id: num('queue item id'), reason: str('optional reason') }, ['id']),
    run(ctx, a) {
      const item = ctx.db.prepare('SELECT * FROM x_queue WHERE id = ?').get(a.id);
      if (!item) throw new Error(`no queue item #${a.id}`);
      if (item.status === 'posted') throw new Error(`item #${a.id} is already posted`);
      ctx.db.prepare("UPDATE x_queue SET status = 'rejected', decided_at = ?, decided_by = ?, decision_note = ? WHERE id = ?").run(ctx.now(), ownerHandle(ctx), a.reason || null, a.id);
      logAction(ctx.db, ownerHandle(ctx), 'reject_post', { id: a.id, reason: a.reason || null }, ctx.now());
      return { id: a.id, status: 'rejected' };
    },
  },
  {
    name: 'action_log',
    description: 'Read the append-only, hash-chained action log (newest first) and verify the chain.',
    inputSchema: obj({ limit: num('default 20') }),
    run(ctx, a) {
      const rows = ctx.db.prepare('SELECT * FROM action_log ORDER BY seq DESC LIMIT ?').all(a.limit || 20);
      return { verify: verifyLog(ctx.db), entries: rows.map((r) => ({ seq: r.seq, at: new Date(r.at).toISOString(), actor: r.actor, action: r.action, details: JSON.parse(r.details), hash: r.hash.slice(0, 12) })) };
    },
  },
];

export const COMMAND_MAP = new Map(COMMANDS.map((c) => [c.name, c]));

export async function runCommand(ctx, name, args = {}) {
  const c = COMMAND_MAP.get(name);
  if (!c) throw new Error(`unknown command "${name}"`);
  args = Object.fromEntries(Object.entries(args || {}).filter(([, v]) => v !== undefined && v !== null));
  const allowed = new Set(Object.keys(c.inputSchema.properties));
  for (const k of Object.keys(args)) if (!allowed.has(k)) throw new Error(`${name}: unknown argument "${k}"`);
  for (const k of c.inputSchema.required || []) if (args[k] === undefined || args[k] === '') throw new Error(`${name}: "${k}" is required`);
  return c.run(ctx, args);
}
