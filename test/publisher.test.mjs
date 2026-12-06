import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oauthSignature, oauthHeader, publishToX, publisherStatus } from '../src/publisher/x.mjs';
import { composeForX, composeChangelog, xLength, EXCERPT_MAX } from '../src/publisher/compose.mjs';
import { fakeFetch } from './helpers.mjs';

test('OAuth 1.0a signature matches the example in X developer docs', () => {
  // https://developer.x.com/en/docs/authentication/oauth-1-0a/creating-a-signature
  const params = {
    status: 'Hello Ladies + Gentlemen, a signed OAuth request!', include_entities: 'true',
    oauth_consumer_key: 'xvz1evFS4wEEPTGEFPHBog', oauth_nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
    oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: '1318622958',
    oauth_token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', oauth_version: '1.0',
  };
  const sig = oauthSignature('POST', 'https://api.twitter.com/1.1/statuses/update.json', params, 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE');
  assert.equal(sig, 'hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
});

test('default mode is dry-run; live needs the flag AND all credentials', () => {
  assert.equal(publisherStatus({}).mode, 'dry-run');
  assert.equal(publisherStatus({ US_X_PUBLISH: 'live' }).mode, 'dry-run');
  assert.equal(publisherStatus({ X_API_KEY: 'a', X_API_SECRET: 'b', X_ACCESS_TOKEN: 'c', X_ACCESS_TOKEN_SECRET: 'd' }).mode, 'dry-run');
  assert.equal(publisherStatus({ US_X_PUBLISH: 'live', X_API_KEY: 'a', X_API_SECRET: 'b', X_ACCESS_TOKEN: 'c', X_ACCESS_TOKEN_SECRET: 'd' }).mode, 'live');
});

test('dry-run never calls the network', async () => {
  const f = fakeFetch([]);
  const r = await publishToX('hello', { env: {}, fetch: f });
  assert.equal(r.dryRun, true);
  assert.equal(f.calls.length, 0);
});

test('live mode sends one signed POST to /2/tweets (fake X API)', async () => {
  const env = { US_X_PUBLISH: 'live', X_API_KEY: 'k', X_API_SECRET: 'SECRET_ONE', X_ACCESS_TOKEN: 't', X_ACCESS_TOKEN_SECRET: 'SECRET_TWO' };
  const f = fakeFetch([['api.x.com/2/tweets', { data: { id: '123', text: 'hello' } }, 201]]);
  const r = await publishToX('hello', { env, fetch: f });
  assert.equal(r.xPostId, '123');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.match(f.calls[0].init.headers.Authorization, /^OAuth oauth_consumer_key="k", .*oauth_signature="/);
  assert.doesNotMatch(JSON.stringify(r) + f.calls[0].init.headers.Authorization, /SECRET_/, 'secrets are never returned or sent in clear');
  assert.match(oauthHeader('POST', 'https://api.x.com/2/tweets', { apiKey: 'k', apiSecret: 's', accessToken: 't', accessTokenSecret: 'ts' }, { nonce: 'n', timestamp: 1 }), /oauth_nonce="n"/);
});

test('X API errors are raised, not swallowed', async () => {
  const env = { US_X_PUBLISH: 'live', X_API_KEY: 'k', X_API_SECRET: 's', X_ACCESS_TOKEN: 't', X_ACCESS_TOKEN_SECRET: 'ts' };
  await assert.rejects(publishToX('x', { env, fetch: fakeFetch([['api.x.com', { title: 'Forbidden' }, 403]]) }), /HTTP 403/);
});

test('third-party posts become an attributed short quote with a link, never a bare copy', () => {
  const long = 'word '.repeat(100).trim();
  const p = { source: 'bluesky', authorKey: 'bsky:did:plc:x', authorHandle: 'someone.bsky.social@bluesky', text: long, url: 'https://bsky.app/profile/someone.bsky.social/post/1' };
  const c = composeForX(p, 'local:me');
  assert.equal(c.kind, 'share');
  assert.match(c.text, /^“word/);
  assert.match(c.text, /via someone\.bsky\.social on Bluesky\nhttps:\/\/bsky\.app\//);
  assert.doesNotMatch(c.text, /@someone/, 'no @-mention of an unrelated X account');
  assert.ok(c.text.length < long.length && c.text.indexOf('”') <= EXCERPT_MAX + 2);
  assert.ok(xLength(c.text) <= 280);
  assert.throws(() => composeForX({ ...p, url: null }, 'local:me'), /no source URL/);
});

test('own local posts go out as written; other local users are attributed', () => {
  assert.equal(composeForX({ source: 'local', authorKey: 'local:me', authorHandle: 'me', text: 'mine' }, 'local:me').text, 'mine');
  assert.match(composeForX({ source: 'local', authorKey: 'local:ana', authorHandle: 'ana', text: 'hers' }, 'local:me').text, /via ana on universal-social/);
  assert.throws(() => composeForX({ source: 'local', authorKey: 'local:me', authorHandle: 'me', text: 'x'.repeat(281) }, 'local:me'), /X allows 280/);
});

test('xLength counts URLs as 23 and wide characters as 2', () => {
  assert.equal(xLength('hi https://example.com/very/long/path/that/is/long'), 3 + 23);
  assert.equal(xLength('日本'), 4);
});

test('changelog posts stay under 280 and link the upstream commit', () => {
  const v = { short: 'abc1234', date: '2026-12-02T00:00:00Z', url: 'https://github.com/xai-org/x-algorithm/commit/abc', changes: Array.from({ length: 30 }, (_, i) => ({ key: `rust_home_mixer_head_${i}_weight`, old: i, new: i + 1 })) };
  const c = composeChangelog(v, (k) => k.replace(/^rust_home_mixer_/, '').replace(/_weight$/, ''));
  assert.ok(xLength(c.text) <= 280);
  assert.match(c.text, /head_0 0→1/);
  assert.match(c.text, /…\nhttps:\/\/github\.com\/xai-org\/x-algorithm\/commit\/abc$/);
});
