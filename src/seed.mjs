// Demo data: three local users and a handful of posts, all local and fake.
import { upsertPost, logAction } from './db.mjs';
import { makeLocalPost } from './adapters/local.mjs';

const USERS = [
  ['ana', 'Ana (demo)'], ['ben', 'Ben (demo)'], ['cai', 'Cai (demo)'],
];
const POSTS = [
  ['ana', 'Shipping a tiny open-source ranking explainer today. What would you want it to show first?', 30],
  ['ben', 'Hot take: a feed you can audit beats a feed you have to trust.', 90],
  ['cai', 'Reading the x-algorithm diff from this week. The not-interested penalty went up again.', 200],
  ['ana', 'Second post from Ana so author diversity has something to do.', 300],
  ['ben', 'Long-form thought: if every ranking change ships with a public changelog and an old-vs-new comparison, people can see exactly what moved their posts and why, instead of guessing from vibes. https://github.com/xai-org/x-algorithm', 500],
  ['cai', 'Quiet morning. Coffee, then code.', 1200],
];

export function seedDemo(ctx, ownerHandle) {
  const { db } = ctx;
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'seeded'").get()) return { seeded: false, note: 'demo data already present' };
  const now = ctx.now();
  for (const [h, name] of USERS) db.prepare('INSERT OR IGNORE INTO users (key, handle, name, created_at) VALUES (?, ?, ?, ?)').run(`local:${h}`, h, name, now);
  const owner = `local:${ownerHandle}`;
  for (const [a, b] of [[owner, 'local:ana'], [owner, 'local:ben'], ['local:ana', owner], ['local:ben', 'local:cai']]) db.prepare('INSERT OR IGNORE INTO follows VALUES (?, ?)').run(a, b);
  const ids = [];
  for (const [h, text, minsAgo] of POSTS) {
    const u = { key: `local:${h}`, handle: h, name: h };
    const p = makeLocalPost({ user: u, text, now: now - minsAgo * 60000 });
    upsertPost(db, p, now);
    ids.push(p.id);
  }
  db.prepare('INSERT OR IGNORE INTO likes VALUES (?, ?)').run(owner, ids[1]);
  db.prepare('INSERT OR IGNORE INTO likes VALUES (?, ?)').run('local:ana', ids[1]);
  db.prepare('INSERT OR IGNORE INTO reposts VALUES (?, ?, ?)').run('local:ben', ids[2], now - 100 * 60000);
  const reply = makeLocalPost({ user: { key: 'local:cai', handle: 'cai', name: 'cai' }, text: 'A per-post score breakdown, please.', replyTo: ids[0], now: now - 20 * 60000 });
  upsertPost(db, reply, now);
  db.prepare("INSERT INTO settings (key, value) VALUES ('seeded', '1')").run();
  logAction(db, ownerHandle, 'seed_demo', { users: USERS.map((u) => u[0]), posts: ids.length + 1 }, now);
  return { seeded: true, users: [ownerHandle, ...USERS.map((u) => u[0])], posts: ids.length + 1 };
}
