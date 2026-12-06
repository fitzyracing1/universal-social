// Port of the additive ("weighted") value model in xai-org/x-algorithm
// (xai-value-model/scoring.rs + weights.rs, Apache-2.0), and of the
// post-fusion author-diversity and out-of-network multipliers. Modified:
// rewritten in JavaScript, video/completion heads omitted (no video here).
// The same math is mirrored in Python by fitzyracing1/x-algo-scorer.
import { HEADS, NEGATIVE_HEADS } from './params-parser.mjs';
import { NEGATIVE_SCORES_OFFSET } from './weights.mjs';

const POSITIVE_SUM_HEADS = HEADS.filter((h) => !NEGATIVE_HEADS.includes(h) && !h.startsWith('cont_'));

export function negativeSum(w) {
  return -NEGATIVE_HEADS.reduce((s, h) => s + w.heads[h], 0);
}
export function totalSum(w) {
  return POSITIVE_SUM_HEADS.reduce((s, h) => s + w.heads[h], 0) + negativeSum(w);
}

/** Effective per-head weights for one candidate (boosts and eligibility gates). */
export function effectiveWeights(w, flags = {}) {
  const e = { ...w.heads };
  if (flags.mutualFollow) {
    if (w.replyBoost) e.reply += w.replyBoost;
    if (w.dwellBoost) e.dwell += w.dwellBoost;
  }
  if (!flags.vqvEligible) e.vqv = 0;
  if (!flags.quotedVqvEligible) e.quoted_vqv = 0;
  // post_unexplored_include_out_of_network is false upstream.
  if (!flags.inNetwork) e.post_unexplored = 0;
  return e;
}

/** offset_score() from xai-value-model/scoring.rs (additive mode). */
export function offsetScore(weighted, w) {
  const total = totalSum(w);
  if (total === 0) return Math.max(weighted, 0);
  if (weighted < 0) return ((weighted + negativeSum(w)) / total) * NEGATIVE_SCORES_OFFSET;
  return weighted + NEGATIVE_SCORES_OFFSET;
}

/** Score one candidate: per-head terms, weighted sum, offset score. */
export function scoreCandidate(predictions, w, flags = {}) {
  const eff = effectiveWeights(w, flags);
  const terms = {};
  for (const h of HEADS) terms[h] = (predictions[h] ?? 0) * eff[h];
  const weighted = Object.values(terms).reduce((a, b) => a + b, 0);
  return { terms, effectiveWeights: eff, weighted, score: offsetScore(weighted, w) };
}

/** diversity_multiplier() from xai-value-model/scoring.rs. */
export function diversityMultiplier(decay, floor, k) {
  return (1 - floor) * Math.pow(decay, k) + floor;
}

/** author_pool_counts(): k-th post (0-based, by score) of the same author. */
export function authorPoolCounts(authorIds, scores) {
  const order = scores.map((s, i) => [i, s]).sort((a, b) => b[1] - a[1]);
  const counts = new Array(authorIds.length).fill(0);
  const seen = new Map();
  for (const [i] of order) {
    const k = seen.get(authorIds[i]) ?? 0;
    counts[i] = k;
    seen.set(authorIds[i], k + 1);
  }
  return counts;
}

/** Whether the out-of-network factor applies (oon_applies() upstream). */
export function oonApplies(w, c) {
  if (c.inNetwork === false) return true;
  if (c.inNetwork === true) return w.oonRescoreInNetworkRepliesReposts && (c.isReply || c.isRepost);
  return false;
}

/** Post-fusion multipliers for a slate: author diversity x OON weight. */
export function postFusionMultipliers(w, candidates, scores) {
  const div = w.authorDiversity
    ? authorPoolCounts(candidates.map((c) => c.authorKey), scores)
        .map((k) => diversityMultiplier(w.authorDiversityDecay, w.authorDiversityFloor, k))
    : candidates.map(() => 1);
  return candidates.map((c, i) => ({
    authorDiversity: div[i],
    oon: oonApplies(w, c) ? w.oonWeight : 1,
  }));
}
