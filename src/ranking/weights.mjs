// Versioned ranking parameters, read from data/algorithm-versions.json, which
// scripts/sync-algorithm.mjs builds from xai-org/x-algorithm (Apache-2.0).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { HEADS, headKey } from './params-parser.mjs';

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'algorithm-versions.json');

// Used only when a version predates a parameter (noted in the breakdown).
const FALLBACKS = {
  rust_home_mixer_bidirectional_follow_reply_weight_boost: 0,
  rust_home_mixer_bidirectional_follow_dwell_weight_boost: 0,
  rust_home_mixer_enable_author_diversity: true,
  rust_home_mixer_author_diversity_decay: 0.5,
  rust_home_mixer_author_diversity_floor: 0.25,
  rust_home_mixer_oon_weight_factor: 0.75,
  rust_home_mixer_enable_oon_rescore_for_in_network_replies_retweets: true,
  rust_home_mixer_vm_ranker_dpp_enabled: false,
  rust_home_mixer_vm_ranker_dpp_theta: 0.65,
};

/** Upstream constant NEGATIVE_SCORES_OFFSET (xai-value-model/weights.rs). */
export const NEGATIVE_SCORES_OFFSET = 0.001;

let cache;
export function loadVersions(path = DATA) {
  if (!cache || path !== DATA) {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (path !== DATA) return data;
    cache = data;
  }
  return cache;
}

/** Resolve a version by full or short sha, "latest"/undefined = newest. */
export function getVersion(ref, data = loadVersions()) {
  if (!ref || ref === 'latest' || ref === 'head') return data.versions[0];
  const v = data.versions.find((x) => x.sha === ref || x.short === ref || x.sha.startsWith(ref));
  if (!v) throw new Error(`unknown x-algorithm version "${ref}". Known: ${data.versions.map((x) => x.short).join(', ')}`);
  return v;
}

/** Turn a version's raw parameter map into a weights object for the value model. */
export function toWeights(version) {
  const v = version.values;
  const assumed = [];
  const get = (k) => {
    if (k in v) return v[k];
    if (k in FALLBACKS) { assumed.push(k); return FALLBACKS[k]; }
    assumed.push(k);
    return 0; // head did not exist yet at this version
  };
  const heads = Object.fromEntries(HEADS.map((h) => [h, Number(get(headKey(h)))]));
  return {
    version: version.short,
    sha: version.sha,
    date: version.date,
    heads,
    replyBoost: Number(get('rust_home_mixer_bidirectional_follow_reply_weight_boost')),
    dwellBoost: Number(get('rust_home_mixer_bidirectional_follow_dwell_weight_boost')),
    authorDiversity: Boolean(get('rust_home_mixer_enable_author_diversity')),
    authorDiversityDecay: Number(get('rust_home_mixer_author_diversity_decay')),
    authorDiversityFloor: Number(get('rust_home_mixer_author_diversity_floor')),
    oonWeight: Number(get('rust_home_mixer_oon_weight_factor')),
    oonRescoreInNetworkRepliesReposts: Boolean(get('rust_home_mixer_enable_oon_rescore_for_in_network_replies_retweets')),
    dppEnabled: Boolean(get('rust_home_mixer_vm_ranker_dpp_enabled')),
    assumed,
  };
}
