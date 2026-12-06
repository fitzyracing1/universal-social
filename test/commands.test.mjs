import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runCommand, COMMANDS } from '../src/commands.mjs';
import { verifyLog } from '../src/db.mjs';
import { testCtx, fakeFetch } from './helpers.mjs';

const fx = JSON.parse(readFileSync(new URL('./fixtures/bluesky-feed.json', import.meta.url)));
const LIVE = { US_X_PUBLISH: 'live', X_API_KEY: 'k', X_API_SECRET: 's', X_ACCESS_TOKEN: 't', X_ACCESS_TOKEN_SECRET: 'ts' };

test('end to end: seed, ingest, follow, rank, why_this, compare', async () => {
  const ctx = testCtx({ fetch: fakeFetch([['getAuthorFeed', fx]]) });
  await runCommand(ctx, 'seed_demo');
  const ing = await runCommand(ctx, 'ingest', { adapter: 'bluesky', actor: 'example.bsky.social' });
  assert.equal(ing.imported, 1);
  await runCommand(ctx, 'follow', { target: 'example.bsky.social' });
  const feed = await runCommand(ctx, 'rank_feed', { max_age_hours: 1e6 });
  assert.ok(feed.feed.length >= 5);
  assert.ok(feed.feed.some((p) => p.source === 'bluesky'));
  const why = await runCommand(ctx, 'why_this', { post_id: feed.feed[0].id, max_age_hours: undefined });
  assert.equal(why.found, true);
  assert.equal(why.stages.selection.rank, 1);
  const versions = await runCommand(ctx, 'algo_versions');
  const cmp = await runCommand(ctx, 'algo_compare', { from: versions.versions.at(-1).short });
  assert.ok(cmp.rows.length > 0);
  assert.ok(Object.keys(cmp.weightDiff).length > 0);
  const log = await runCommand(ctx, 'action_log', { limit: 50 });
  assert.equal(log.verify.ok, true);
});

test('social actions: compose, reply, like, repost, mute, not interested', async () => {
  const ctx = testCtx();
  await runCommand(ctx, 'seed_demo');
  const a = await runCommand(ctx, 'compose_post', { text: 'hello from ana?', as: 'ana' });
  await runCommand(ctx, 'compose_post', { text: 'reply', as: 'ben', reply_to: a.posted_locally });
  await runCommand(ctx, 'like', { post_id: a.posted_locally });
  await runCommand(ctx, 'repost', { post_id: a.posted_locally, as: 'ben' });
  const th = await runCommand(ctx, 'thread', { post_id: a.posted_locally });
  assert.equal(th.replies.length, 1);
  assert.deepEqual(th.post.counts, { likes: 1, replies: 1, reposts: 1 });
  await runCommand(ctx, 'not_interested', { post_id: a.posted_locally });
  let feed = await runCommand(ctx, 'rank_feed', {});
  assert.ok(!feed.feed.some((p) => p.id === a.posted_locally));
  await runCommand(ctx, 'mute', { target: 'ben' });
  feed = await runCommand(ctx, 'rank_feed', {});
  assert.ok(!feed.feed.some((p) => p.author === 'ben'));
  await assert.rejects(runCommand(ctx, 'like', { post_id: 'nope' }), /no post/);
  await assert.rejects(runCommand(ctx, 'create_user', { handle: 'Bad Handle!' }), /handle must be/);
  await assert.rejects(runCommand(ctx, 'rank_feed', { bogus: 1 }), /unknown argument/);
});

test('X queue: nothing posts without approve_post; dry-run by default', async () => {
  const f = fakeFetch([]);
  const ctx = testCtx({ fetch: f });
  await runCommand(ctx, 'seed_demo');
  const q = await runCommand(ctx, 'compose_post', { text: 'my first universal post', queue_for_x: true });
  assert.equal(q.x.status, 'pending');
  await runCommand(ctx, 'queue_changelog', {});
  assert.equal((await runCommand(ctx, 'list_queue', { status: 'pending' })).length, 2);
  assert.equal(f.calls.length, 0, 'queueing never touches the network');
  await assert.rejects(runCommand(ctx, 'approve_post', { id: q.x.queued }), /approved_by/);
  const r = await runCommand(ctx, 'approve_post', { id: q.x.queued, approved_by: 'owner in chat' });
  assert.equal(r.dryRun, true);
  assert.equal(f.calls.length, 0);
  await assert.rejects(runCommand(ctx, 'queue_for_x', { text: 'my first universal post' }), /already in the queue/);
});

test('X queue: live approval posts exactly once; rejected items can never post', async () => {
  const f = fakeFetch([['api.x.com/2/tweets', { data: { id: '999' } }, 201]]);
  const ctx = testCtx({ fetch: f, env: LIVE });
  const a = await runCommand(ctx, 'queue_for_x', { text: 'approved text' });
  const b = await runCommand(ctx, 'queue_for_x', { text: 'rejected text' });
  const r = await runCommand(ctx, 'approve_post', { id: a.queued, approved_by: 'owner' });
  assert.equal(r.status, 'posted');
  assert.equal(r.url, 'https://x.com/i/status/999');
  await assert.rejects(runCommand(ctx, 'approve_post', { id: a.queued, approved_by: 'owner' }), /is posted/);
  await runCommand(ctx, 'reject_post', { id: b.queued, reason: 'no' });
  await assert.rejects(runCommand(ctx, 'approve_post', { id: b.queued, approved_by: 'owner' }), /is rejected/);
  assert.equal(f.calls.length, 1);
});

test('X queue: a failed post is marked failed and can be retried', async () => {
  let fail = true;
  const fetch = async () => (fail ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 201, json: async () => ({ data: { id: '1' } }) });
  const ctx = testCtx({ fetch, env: LIVE });
  const a = await runCommand(ctx, 'queue_for_x', { text: 'retry me' });
  await assert.rejects(runCommand(ctx, 'approve_post', { id: a.queued, approved_by: 'owner' }), /HTTP 503/);
  assert.equal((await runCommand(ctx, 'list_queue', { status: 'failed' })).length, 1);
  fail = false;
  assert.equal((await runCommand(ctx, 'approve_post', { id: a.queued, approved_by: 'owner' })).status, 'posted');
});

test('action log is append-only and hash-chained', async () => {
  const ctx = testCtx();
  await runCommand(ctx, 'seed_demo');
  await runCommand(ctx, 'pin_version', { version: 'latest' });
  assert.equal(verifyLog(ctx.db).ok, true);
  assert.throws(() => ctx.db.exec('UPDATE action_log SET actor = \'x\''), /append-only/);
  assert.throws(() => ctx.db.exec('DELETE FROM action_log'), /append-only/);
});

test('every command has a JSON schema and description', () => {
  for (const c of COMMANDS) {
    assert.equal(c.inputSchema.type, 'object', c.name);
    assert.ok(c.description.length > 10, c.name);
  }
});
