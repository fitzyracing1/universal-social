import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseParams, HEADS, headKey } from '../src/ranking/params-parser.mjs';
import { scoreCandidate, offsetScore, diversityMultiplier, authorPoolCounts, postFusionMultipliers, negativeSum } from '../src/ranking/value-model.mjs';
import { loadVersions, getVersion, toWeights } from '../src/ranking/weights.mjs';
import { rankFeed, explain, compareVersions } from '../src/ranking/pipeline.mjs';

// Weights and default predictions of fitzyracing1/x-algo-scorer at upstream 30647a8.
const XS_WEIGHTS = { favorite: 0.708, reply: 5.0, retweet: 1.0, photo_expand: 0.05, video_open: 0.0, click: 0.274, open_link: 0.2, profile_click: 0.0, vqv: 0.0, share: 2.118, share_via_dm: 5.0, share_via_copy_link: 0.0, dwell: 0.05, quote: 5.0, quoted_click: 0.05, quoted_vqv: 0.0, follow_author: 4.0, post_unexplored: 0.015, post_video: 0.0, grok_analyze: 0.0, cont_dwell_time: 0.0075, cont_click_dwell_time: 0.385, not_interested: -53.07, block_author: -31.2, mute_author: -58.8, report: -234.0, not_dwelled: -0.02 };
const XS_PREDS = { favorite: 0.02, reply: 0.002, retweet: 0.004, photo_expand: 0.0, video_open: 0.0, click: 0.01, open_link: 0.0, profile_click: 0.002, vqv: 0.0, share: 0.001, share_via_dm: 0.0005, share_via_copy_link: 0.0005, dwell: 0.3, quote: 0.0005, quoted_click: 0.0, quoted_vqv: 0.0, follow_author: 0.0002, post_unexplored: 0.0, post_video: 0.0, grok_analyze: 0.0005, not_interested: 0.0005, block_author: 0.0001, mute_author: 0.0001, report: 5e-05, not_dwelled: 0.45, cont_dwell_time: 4.0, cont_click_dwell_time: 0.0 };
const w = (heads, extra = {}) => ({ heads, replyBoost: 15, dwellBoost: 0, authorDiversity: true, authorDiversityDecay: 0.5, authorDiversityFloor: 0.25, oonWeight: 0.75, oonRescoreInNetworkRepliesReposts: true, version: 'test', assumed: [], ...extra });

test('parses param! declarations, including multi-line ones', () => {
  const src = `param!(ReplyWeight, f64, "rust_home_mixer_reply_weight", 5.0);\nparam!(\n    FavoriteWeight,\n    f64,\n    "rust_home_mixer_favorite_weight",\n    0.708\n);\nparam!(DppEnabled, bool, "rust_home_mixer_vm_ranker_dpp_enabled", true);\nparam!(Name, String, "x_str", "weighted");`;
  assert.deepEqual(parseParams(src), { rust_home_mixer_reply_weight: 5, rust_home_mixer_favorite_weight: 0.708, rust_home_mixer_vm_ranker_dpp_enabled: true });
});

test('value model matches fitzyracing1/x-algo-scorer output', () => {
  const r = scoreCandidate(XS_PREDS, w(XS_WEIGHTS), { inNetwork: true });
  assert.ok(Math.abs(r.weighted - 0.027583) < 1e-9, `weighted ${r.weighted}`);
  assert.ok(Math.abs(r.score - 0.028583) < 1e-9);
  const mutual = scoreCandidate(XS_PREDS, w(XS_WEIGHTS), { inNetwork: true, mutualFollow: true });
  assert.ok(Math.abs(mutual.weighted - 0.057583) < 1e-9, 'mutual-follow reply boost +15');
});

test('offset_score squashes negative scores below NEGATIVE_SCORES_OFFSET', () => {
  const ww = w(XS_WEIGHTS);
  const neg = offsetScore(-1, ww);
  assert.ok(neg > 0 && neg < 0.001, `got ${neg}`);
  assert.equal(offsetScore(2, ww), 2.001);
  assert.ok(negativeSum(ww) > 0);
});

test('author diversity and out-of-network multipliers follow upstream formulas', () => {
  assert.equal(diversityMultiplier(0.5, 0.25, 0), 1);
  assert.equal(diversityMultiplier(0.5, 0.25, 1), 0.625);
  assert.deepEqual(authorPoolCounts(['a', 'a', 'b', 'a'], [3, 5, 4, 1]), [1, 0, 0, 2]);
  const m = postFusionMultipliers(w(XS_WEIGHTS), [{ authorKey: 'a', inNetwork: true }, { authorKey: 'b', inNetwork: false }, { authorKey: 'c', inNetwork: true, isRepost: true }], [1, 1, 1]);
  assert.deepEqual(m.map((x) => x.oon), [1, 0.75, 0.75]);
});

test('bundled versions come from real upstream commits and chain old -> new', () => {
  const d = loadVersions();
  assert.equal(d.source, 'https://github.com/xai-org/x-algorithm');
  assert.ok(d.versions.length >= 2);
  for (let i = 0; i < d.versions.length - 1; i++) {
    const newer = d.versions[i], older = d.versions[i + 1];
    assert.ok(newer.date >= older.date);
    for (const c of newer.changes) assert.equal(older.values[c.key] ?? null, c.old, `${newer.short} ${c.key}`);
  }
  const latest = toWeights(getVersion('latest'));
  for (const h of HEADS) assert.equal(typeof latest.heads[h], 'number');
  assert.throws(() => getVersion('nope'), /unknown x-algorithm version/);
  assert.equal(getVersion(d.versions[1].short).sha, d.versions[1].sha);
});

const NOW = Date.parse('2026-12-06T10:00:00Z');
const post = (id, authorKey, text, extra = {}) => ({ id, source: 'local', authorKey, authorHandle: authorKey.split(':')[1], text, createdAt: NOW - 3.6e6, replyTo: null, counts: { likes: 0, replies: 0, reposts: 0 }, hasLink: false, hasMedia: false, ...extra });
const viewer = (extra = {}) => ({ userKey: 'local:me', following: new Set(['local:ana']), followers: new Set(['local:ana']), likedAuthors: new Map(), notInterested: new Set(), notInterestedAuthors: new Set(), mutedAuthors: new Set(), mutedWords: [], repostsByFollowed: [], ...extra });

test('pipeline applies filters and records why each post was removed', () => {
  const posts = [
    post('p1', 'local:ana', 'hello?'), post('p2', 'local:me', 'my own post'),
    post('p3', 'local:zed', 'muted author'), post('p4', 'local:bob', 'contains spoiler here'),
    post('p5', 'local:bob', 'old', { createdAt: NOW - 1000 * 3.6e6 }), post('p6', 'local:bob', 'meh'),
    post('r1', 'local:bob', 'a reply', { replyTo: 'p1' }),
  ];
  const r = rankFeed({ posts, viewer: viewer({ mutedAuthors: new Set(['local:zed']), mutedWords: ['spoiler'], notInterested: new Set(['p6']) }), weights: toWeights(getVersion('latest')), now: NOW });
  assert.deepEqual(r.items.map((i) => i.post.id), ['p1']);
  const failed = (id) => r.trace.find((t) => t.post === id).filters.find((f) => !f.passed).filter;
  assert.equal(failed('p2'), 'self_tweet_filter');
  assert.equal(failed('p3'), 'author_socialgraph_filter');
  assert.equal(failed('p4'), 'viewer_muted_keyword_filter');
  assert.equal(failed('p5'), 'age_filter');
  assert.equal(failed('p6'), 'not_interested_feedback');
  assert.equal(r.trace.find((t) => t.post === 'r1'), undefined, 'replies are not feed roots');
});

test('in-network mutual-follow post beats identical out-of-network post; why_this explains it', () => {
  const posts = [post('in', 'local:ana', 'same text'), post('out', 'local:bob', 'same text')];
  const wts = toWeights(getVersion('latest'));
  const r = rankFeed({ posts, viewer: viewer(), weights: wts, now: NOW });
  assert.equal(r.items[0].post.id, 'in');
  const e = explain(r, 'out', wts);
  assert.equal(e.found, true);
  assert.equal(e.stages.postFusion.oon, wts.oonWeight);
  assert.match(e.stages.source, /out_of_network/);
  assert.ok(e.stages.scoring.terms.length > 0);
  assert.equal(explain(r, 'missing', wts).found, false);
});

test('same author is down-weighted by author diversity', () => {
  const posts = [post('a1', 'local:ana', 'one'), post('a2', 'local:ana', 'two'), post('a3', 'local:ana', 'three')];
  const wts = toWeights(getVersion('latest'));
  const r = rankFeed({ posts, viewer: viewer(), weights: wts, now: NOW });
  const mult = r.items.map((i) => r.trace.find((t) => t.post === i.post.id).multipliers.authorDiversity);
  assert.deepEqual(mult, [1, 0.625, 0.4375]);
});

test('compareVersions shows rank movement between two weight versions', () => {
  const d = loadVersions();
  const posts = [post('link', 'local:bob', 'read this https://example.com', { hasLink: true }), post('q', 'local:ana', 'question?'), post('plain', 'local:cai', 'plain')];
  const c = compareVersions({ posts, viewer: viewer(), from: toWeights(d.versions.at(-1)), to: toWeights(d.versions[0]), now: NOW });
  assert.equal(c.rows.length, 3);
  for (const row of c.rows) assert.equal(typeof row.oldRank, 'number');
  assert.match(c.summary, /top posts moved/);
});
