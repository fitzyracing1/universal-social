// Local-only storage: one SQLite file on the machine running universal-social.
// Uses Node's built-in node:sqlite (no native dependencies, no server).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

export function defaultDbPath() {
  if (process.env.US_DB_PATH) return process.env.US_DB_PATH;
  const dir = process.env.US_DATA_DIR || join(homedir(), '.universal-social');
  return join(dir, 'social.db');
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  key TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, external_id TEXT, url TEXT,
  author_key TEXT NOT NULL, author_handle TEXT NOT NULL, author_name TEXT,
  text TEXT NOT NULL, created_at INTEGER NOT NULL, reply_to TEXT,
  ext_likes INTEGER NOT NULL DEFAULT 0, ext_replies INTEGER NOT NULL DEFAULT 0,
  ext_reposts INTEGER NOT NULL DEFAULT 0, has_link INTEGER NOT NULL DEFAULT 0,
  has_media INTEGER NOT NULL DEFAULT 0, ingested_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_author ON posts(author_key);
CREATE TABLE IF NOT EXISTS follows (follower TEXT NOT NULL, followee TEXT NOT NULL, PRIMARY KEY (follower, followee));
CREATE TABLE IF NOT EXISTS likes (user TEXT NOT NULL, post_id TEXT NOT NULL, PRIMARY KEY (user, post_id));
CREATE TABLE IF NOT EXISTS reposts (user TEXT NOT NULL, post_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user, post_id));
CREATE TABLE IF NOT EXISTS not_interested (user TEXT NOT NULL, post_id TEXT NOT NULL, PRIMARY KEY (user, post_id));
CREATE TABLE IF NOT EXISTS mutes (user TEXT NOT NULL, author_key TEXT NOT NULL, PRIMARY KEY (user, author_key));
CREATE TABLE IF NOT EXISTS muted_words (user TEXT NOT NULL, word TEXT NOT NULL, PRIMARY KEY (user, word));
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS x_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, text TEXT NOT NULL,
  source_post_id TEXT, source_url TEXT, attribution TEXT,
  status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, created_by TEXT NOT NULL,
  decided_at INTEGER, decided_by TEXT, decision_note TEXT,
  posted_at INTEGER, x_post_id TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS action_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, details TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS action_log_no_update BEFORE UPDATE ON action_log
  BEGIN SELECT RAISE(ABORT, 'action_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS action_log_no_delete BEFORE DELETE ON action_log
  BEGIN SELECT RAISE(ABORT, 'action_log is append-only'); END;
`;

export function openDb(path = defaultDbPath()) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}

const GENESIS = '0'.repeat(64);
export function hashEntry(prev, at, actor, action, details) {
  return createHash('sha256').update(`${prev}|${at}|${actor}|${action}|${details}`).digest('hex');
}

/** Append one entry to the hash-chained, append-only action log. */
export function logAction(db, actor, action, details = {}, now = Date.now()) {
  const last = db.prepare('SELECT hash FROM action_log ORDER BY seq DESC LIMIT 1').get();
  const prev = last ? last.hash : GENESIS;
  const d = JSON.stringify(details);
  const hash = hashEntry(prev, now, actor, action, d);
  db.prepare('INSERT INTO action_log (at, actor, action, details, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?)')
    .run(now, actor, action, d, prev, hash);
  return hash;
}

/** Re-walk the chain; returns { ok, entries, brokenAt }. */
export function verifyLog(db) {
  let prev = GENESIS;
  let n = 0;
  for (const r of db.prepare('SELECT * FROM action_log ORDER BY seq').all()) {
    const expect = hashEntry(prev, r.at, r.actor, r.action, r.details);
    if (r.prev_hash !== prev || r.hash !== expect) return { ok: false, entries: n, brokenAt: r.seq };
    prev = r.hash;
    n++;
  }
  return { ok: true, entries: n, head: prev };
}

export function getSetting(db, key, fallback = null) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : fallback;
}
export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

export function upsertPost(db, p, now = Date.now()) {
  db.prepare(`INSERT INTO posts (id, source, external_id, url, author_key, author_handle, author_name, text,
      created_at, reply_to, ext_likes, ext_replies, ext_reposts, has_link, has_media, ingested_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET ext_likes = excluded.ext_likes, ext_replies = excluded.ext_replies,
      ext_reposts = excluded.ext_reposts, text = excluded.text, author_name = excluded.author_name`)
    .run(p.id, p.source, p.externalId ?? null, p.url ?? null, p.authorKey, p.authorHandle, p.authorName ?? null,
      p.text, p.createdAt, p.replyTo ?? null, p.counts?.likes ?? 0, p.counts?.replies ?? 0,
      p.counts?.reposts ?? 0, p.hasLink ? 1 : 0, p.hasMedia ? 1 : 0, now);
}

/** All posts with local + external engagement counts merged. */
export function allPosts(db) {
  return db.prepare(`SELECT p.*,
      p.ext_likes + (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS likes,
      p.ext_replies + (SELECT COUNT(*) FROM posts r WHERE r.reply_to = p.id) AS replies,
      p.ext_reposts + (SELECT COUNT(*) FROM reposts s WHERE s.post_id = p.id) AS reposts
    FROM posts p`).all().map(rowToPost);
}

export function getPost(db, id) {
  return allPosts(db).find((p) => p.id === id) || null;
}

function rowToPost(r) {
  return {
    id: r.id, source: r.source, externalId: r.external_id, url: r.url,
    authorKey: r.author_key, authorHandle: r.author_handle, authorName: r.author_name,
    text: r.text, createdAt: r.created_at, replyTo: r.reply_to,
    counts: { likes: r.likes, replies: r.replies, reposts: r.reposts },
    hasLink: !!r.has_link, hasMedia: !!r.has_media,
  };
}

export function viewerContext(db, userKey) {
  const col = (sql) => new Set(db.prepare(sql).all(userKey).map((r) => Object.values(r)[0]));
  const following = col('SELECT followee FROM follows WHERE follower = ?');
  const followers = col('SELECT follower FROM follows WHERE followee = ?');
  const likedAuthors = new Map();
  for (const r of db.prepare('SELECT p.author_key AS a, COUNT(*) AS n FROM likes l JOIN posts p ON p.id = l.post_id WHERE l.user = ? GROUP BY p.author_key').all(userKey)) likedAuthors.set(r.a, r.n);
  const notInterested = col('SELECT post_id FROM not_interested WHERE user = ?');
  const notInterestedAuthors = new Set(db.prepare('SELECT DISTINCT p.author_key AS a FROM not_interested n JOIN posts p ON p.id = n.post_id WHERE n.user = ?').all(userKey).map((r) => r.a));
  const reposts = db.prepare('SELECT user, post_id, created_at FROM reposts').all();
  return {
    userKey, following, followers, likedAuthors, notInterested, notInterestedAuthors,
    mutedAuthors: col('SELECT author_key FROM mutes WHERE user = ?'),
    mutedWords: [...col('SELECT word FROM muted_words WHERE user = ?')],
    repostsByFollowed: reposts.filter((r) => following.has(r.user)),
  };
}
