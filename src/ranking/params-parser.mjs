// Parses `param!(Name, type, "key", default)` declarations from the Rust
// parameter files in xai-org/x-algorithm (Apache-2.0). Only numeric and
// boolean defaults are returned.

/** Parameter keys this app ranks with (see docs/RANKING.md). */
export const HEADS = [
  'favorite', 'reply', 'retweet', 'photo_expand', 'video_open', 'click', 'open_link',
  'profile_click', 'vqv', 'share', 'share_via_dm', 'share_via_copy_link', 'dwell', 'quote',
  'quoted_click', 'quoted_vqv', 'follow_author', 'post_unexplored', 'post_video', 'grok_analyze',
  'not_interested', 'block_author', 'mute_author', 'report', 'not_dwelled',
  'cont_dwell_time', 'cont_click_dwell_time',
];
export const NEGATIVE_HEADS = ['not_interested', 'block_author', 'mute_author', 'report', 'not_dwelled'];

export const headKey = (h) => `rust_home_mixer_${h}_weight`;

export const EXTRA_KEYS = [
  'rust_home_mixer_bidirectional_follow_reply_weight_boost',
  'rust_home_mixer_bidirectional_follow_dwell_weight_boost',
  'rust_home_mixer_enable_author_diversity',
  'rust_home_mixer_author_diversity_decay',
  'rust_home_mixer_author_diversity_floor',
  'rust_home_mixer_oon_weight_factor',
  'rust_home_mixer_enable_oon_rescore_for_in_network_replies_retweets',
  'rust_home_mixer_vm_ranker_dpp_enabled',
  'rust_home_mixer_vm_ranker_dpp_theta',
];

export const RANKING_KEYS = [...HEADS.map(headKey), ...EXTRA_KEYS];

const PARAM_RE = /param!\(\s*([A-Za-z0-9_]+)\s*,\s*([A-Za-z0-9_<>]+)\s*,\s*"([^"]+)"\s*,\s*([^)]*?)\s*,?\s*\)/g;

export function parseParams(source) {
  const out = {};
  for (const m of source.matchAll(PARAM_RE)) {
    const [, , type, key, rawDefault] = m;
    const raw = rawDefault.trim();
    let value;
    if (type === 'bool') {
      if (raw !== 'true' && raw !== 'false') continue;
      value = raw === 'true';
    } else if (/^(f32|f64|u\d+|i\d+|usize|isize)$/.test(type)) {
      const n = Number(raw.replace(/_/g, ''));
      if (!Number.isFinite(n)) continue;
      value = n;
    } else continue;
    if (!(key in out)) out[key] = value;
  }
  return out;
}
