import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bluesky } from '../src/adapters/bluesky.mjs';
import { mastodon } from '../src/adapters/mastodon.mjs';
import { describeAdapters, getAdapter, stripHtml } from '../src/adapters/index.mjs';
import { fakeFetch } from './helpers.mjs';

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

test('bluesky adapter normalizes public AppView posts and skips empty ones', async () => {
  const f = fakeFetch([['getAuthorFeed', fx('bluesky-feed.json')]]);
  const posts = await bluesky.fetch({ actor: 'example.bsky.social', limit: 5 }, { fetch: f });
  assert.equal(posts.length, 1);
  const p = posts[0];
  assert.equal(p.id, 'bsky:at://did:plc:example123/app.bsky.feed.post/3abc');
  assert.equal(p.url, 'https://bsky.app/profile/example.bsky.social/post/3abc');
  assert.equal(p.authorKey, 'bsky:did:plc:example123');
  assert.deepEqual(p.counts, { likes: 12, replies: 3, reposts: 5 });
  assert.equal(p.hasLink, true);
  assert.match(f.calls[0].url, /^https:\/\/public\.api\.bsky\.app\/xrpc\/app\.bsky\.feed\.getAuthorFeed\?actor=example\.bsky\.social&limit=5/);
  assert.equal(f.calls[0].init.method, undefined, 'GET only');
});

test('bluesky adapter defaults to the public whats-hot feed', async () => {
  const f = fakeFetch([['getFeed', fx('bluesky-feed.json')]]);
  await bluesky.fetch({}, { fetch: f });
  assert.match(f.calls[0].url, /app\.bsky\.feed\.getFeed\?feed=at%3A%2F%2F/);
});

test('mastodon adapter strips HTML, keeps only public posts, qualifies handles', async () => {
  const f = fakeFetch([['timelines/tag/opensource', fx('mastodon-tag.json')]]);
  const posts = await mastodon.fetch({ instance: 'social.example', tag: 'opensource' }, { fetch: f });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].text, 'Open source & links\nsecond line');
  assert.equal(posts[0].authorKey, 'mastodon:alice@social.example');
  assert.deepEqual(posts[0].counts, { likes: 9, replies: 2, reposts: 5 });
  assert.equal(f.calls[0].url, 'https://social.example/api/v1/timelines/tag/opensource?limit=20');
});

test('mastodon adapter rejects instance values that are not host names', async () => {
  await assert.rejects(mastodon.fetch({ instance: 'evil.example/../x?y' }, { fetch: fakeFetch([]) }), /plain host name/);
});

test('adapter errors surface the HTTP status', async () => {
  await assert.rejects(bluesky.fetch({ actor: 'x' }, { fetch: fakeFetch([['getAuthorFeed', {}, 500]]) }), /HTTP 500/);
});

test('registry lists live and placeholder adapters; X reading is honest about being unimplemented', async () => {
  const list = describeAdapters();
  assert.deepEqual(list.map((a) => a.id), ['local', 'bluesky', 'mastodon', 'x']);
  assert.ok(list.filter((a) => a.id !== 'local').every((a) => a.readOnly));
  await assert.rejects(getAdapter('x').fetch(), /not implemented/);
  assert.throws(() => getAdapter('myspace'), /unknown adapter/);
  assert.equal(stripHtml('<p>a &lt;b&gt;</p>'), 'a <b>');
});
