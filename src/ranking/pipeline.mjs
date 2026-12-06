// A small For You pipeline shaped like home-mixer in xai-org/x-algorithm:
// sources -> hydration -> filters -> scoring -> post-fusion -> selection.
// Each stage records what it did so why_this can explain any post.
import { features, predict } from './predict.mjs';
import { scoreCandidate, postFusionMultipliers } from './value-model.mjs';

export const DEFAULT_MAX_AGE_HOURS = 24 * 30;

export function rankFeed({ posts, viewer, weights, now = Date.now(), limit = 20, maxAgeHours = DEFAULT_MAX_AGE_HOURS }) {
  const trace = new Map();
  const byId = new Map(posts.map((p) => [p.id, p]));

  // 1. Sources
  const candidates = [];
  for (const p of posts) {
    if (p.replyTo) continue; // replies are shown in threads, not as feed roots
    const src = viewer.following.has(p.authorKey) ? 'in_network (you follow the author)' : `out_of_network (${p.source})`;
    candidates.push({ ...p, sourceStage: src });
  }
  for (const r of viewer.repostsByFollowed) {
    const p = byId.get(r.post_id);
    if (!p || p.replyTo) continue;
    candidates.push({ ...p, id: p.id, repostedBy: r.user, isRepost: true, sourceStage: `in_network (reposted by ${r.user})` });
  }
  for (const c of candidates) trace.set(traceKey(c), { post: c.id, source: c.sourceStage, filters: [] });

  // 2-3. Hydration + filters (names follow home-mixer/filters/*.rs)
  const filters = [
    ['self_tweet_filter', (c) => c.authorKey !== viewer.userKey || 'your own post'],
    ['age_filter', (c) => (now - c.createdAt) / 3.6e6 <= maxAgeHours || `older than ${maxAgeHours}h`],
    ['author_socialgraph_filter', (c) => !viewer.mutedAuthors.has(c.authorKey) || 'you muted the author'],
    ['viewer_muted_keyword_filter', (c) => {
      const hit = viewer.mutedWords.find((w) => c.text.toLowerCase().includes(w.toLowerCase()));
      return !hit || `contains muted word "${hit}"`;
    }],
    ['not_interested_feedback', (c) => !viewer.notInterested.has(c.id) || 'you marked it not interested'],
  ];
  let alive = candidates;
  for (const [name, fn] of filters) {
    alive = alive.filter((c) => {
      const res = fn(c);
      trace.get(traceKey(c)).filters.push({ filter: name, passed: res === true, reason: res === true ? null : res });
      return res === true;
    });
  }
  // drop_duplicates_filter / retweet_deduplication_filter: keep one copy per post id.
  const seen = new Set();
  alive = alive.filter((c) => {
    const dup = seen.has(c.id);
    seen.add(c.id);
    trace.get(traceKey(c)).filters.push({ filter: 'retweet_deduplication_filter', passed: !dup, reason: dup ? 'already in feed via another source' : null });
    return !dup;
  });

  // 4. Scoring (stand-in predictions x real x-algorithm weights)
  const scored = alive.map((c) => {
    const f = features(c, viewer, now);
    const predictions = predict(f);
    const flags = { inNetwork: f.inNetwork, mutualFollow: f.mutualFollow };
    const s = scoreCandidate(predictions, weights, flags);
    return { c, f, predictions, flags, ...s };
  });

  // 5. Post-fusion multipliers (author diversity, out-of-network factor)
  const mult = postFusionMultipliers(weights, scored.map((s) => ({ authorKey: s.c.authorKey, inNetwork: s.f.inNetwork, isRepost: !!s.c.isRepost, isReply: false })), scored.map((s) => s.score));
  scored.forEach((s, i) => { s.multipliers = mult[i]; s.final = s.score * mult[i].authorDiversity * mult[i].oon; });

  // 6. Selection (top_k_score_selector)
  scored.sort((a, b) => b.final - a.final || b.c.createdAt - a.c.createdAt);
  const items = scored.slice(0, limit).map((s, i) => ({ rank: i + 1, post: s.c, score: s.final }));
  scored.forEach((s, i) => Object.assign(trace.get(traceKey(s.c)), {
    features: s.f, predictions: s.predictions, flags: s.flags, terms: s.terms,
    effectiveWeights: s.effectiveWeights, weighted: s.weighted, offsetScore: s.score,
    multipliers: s.multipliers, final: s.final, rank: i + 1, selected: i < limit,
  }));
  return { version: weights.version, items, trace: [...trace.values()], candidates: candidates.length };
}

const traceKey = (c) => `${c.id}|${c.repostedBy || ''}`;

/** Human-readable breakdown for one post. */
export function explain(result, postId, weights) {
  const entries = result.trace.filter((t) => t.post === postId);
  if (!entries.length) return { postId, found: false, reason: 'not a feed candidate (replies and unknown ids never enter the For You sources)' };
  const t = entries.find((e) => e.rank) || entries[0];
  const topTerms = t.terms ? Object.entries(t.terms).filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .map(([head, contribution]) => ({ head, prediction: t.predictions[head], weight: t.effectiveWeights[head], contribution })) : [];
  return {
    postId, found: true, version: weights.version, versionDate: weights.date,
    stages: {
      source: t.source,
      filters: t.filters,
      scoring: t.terms ? { weightedSum: t.weighted, offsetScore: t.offsetScore, terms: topTerms } : null,
      postFusion: t.multipliers || null,
      selection: t.rank ? { rank: t.rank, selected: t.selected, finalScore: t.final } : { removed: true },
    },
    features: t.features || null,
    assumedParams: weights.assumed,
    caveat: 'Weights are the real xai-org/x-algorithm defaults at this version. Predictions are a local stand-in heuristic (src/ranking/predict.mjs), not X\'s Phoenix model.',
  };
}

/** Compare two weight versions over the same candidates. */
export function compareVersions({ posts, viewer, from, to, now, limit = 20, maxAgeHours }) {
  const a = rankFeed({ posts, viewer, weights: from, now, limit: 1e9, maxAgeHours });
  const b = rankFeed({ posts, viewer, weights: to, now, limit: 1e9, maxAgeHours });
  const rankA = new Map(a.items.map((i) => [i.post.id + (i.post.repostedBy || ''), i]));
  const rows = b.items.slice(0, limit).map((i) => {
    const old = rankA.get(i.post.id + (i.post.repostedBy || ''));
    return { post: i.post.id, author: i.post.authorHandle, text: i.post.text.slice(0, 80), newRank: i.rank, oldRank: old?.rank ?? null, move: old ? old.rank - i.rank : null, newScore: i.score, oldScore: old?.score ?? null };
  });
  const changed = rows.filter((r) => r.move !== 0).length;
  return { from: from.version, to: to.version, rows, summary: `${changed} of ${rows.length} top posts moved between ${from.version} and ${to.version}` };
}
