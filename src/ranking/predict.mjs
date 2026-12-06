// Stand-in for X's Phoenix model. Upstream, the value-model weights multiply
// per-viewer probabilities predicted by models nobody outside X has. This file
// replaces them with a small, fully transparent heuristic so the ranking runs
// locally. Every input and formula is visible in the why_this breakdown.
// It is NOT X's model and does not predict real X behaviour.

const clamp01 = (x) => Math.min(1, Math.max(0, x));

export function features(post, viewer, now = Date.now()) {
  const ageHours = Math.max(0, (now - post.createdAt) / 3.6e6);
  const c = post.counts || {};
  const engagement = (c.likes || 0) + 2 * (c.replies || 0) + 2 * (c.reposts || 0);
  return {
    inNetwork: viewer.following.has(post.authorKey) || !!post.repostedBy,
    mutualFollow: viewer.following.has(post.authorKey) && viewer.followers.has(post.authorKey),
    affinity: 1 - Math.exp(-(viewer.likedAuthors.get(post.authorKey) || 0) / 3),
    engagementNorm: Math.min(1, Math.log1p(engagement) / Math.log1p(1000)),
    freshness: Math.exp(-ageHours / 48),
    asksQuestion: /\?\s*$|\?\s/.test(post.text),
    long: post.text.length > 140,
    hasLink: !!post.hasLink,
    hasMedia: !!post.hasMedia,
    authorMarkedNotInterested: viewer.notInterestedAuthors.has(post.authorKey),
    ageHours,
  };
}

export function predict(f) {
  const fresh = 0.5 + 0.5 * f.freshness;
  const net = f.inNetwork ? 1 : 0;
  return {
    favorite: clamp01((0.01 + 0.04 * net + 0.05 * f.affinity + 0.03 * f.engagementNorm) * fresh),
    reply: clamp01((0.001 + 0.004 * (f.asksQuestion ? 1 : 0) + 0.003 * (f.mutualFollow ? 1 : 0) + 0.002 * f.affinity) * fresh),
    retweet: clamp01((0.002 + 0.006 * f.engagementNorm) * fresh),
    photo_expand: f.hasMedia ? 0.05 : 0,
    video_open: 0,
    click: 0.01 + (f.long ? 0.01 : 0),
    open_link: f.hasLink ? 0.03 : 0,
    profile_click: f.inNetwork ? 0.002 : 0.004,
    vqv: 0,
    share: clamp01(0.001 + 0.002 * f.engagementNorm),
    share_via_dm: 0.0005,
    share_via_copy_link: 0.0005,
    dwell: clamp01(0.3 + 0.1 * f.affinity),
    quote: clamp01(0.0005 + 0.001 * f.engagementNorm),
    quoted_click: 0,
    quoted_vqv: 0,
    follow_author: f.inNetwork ? 0 : clamp01(0.001 + 0.003 * f.engagementNorm),
    post_unexplored: 0,
    post_video: 0,
    grok_analyze: 0.0005,
    not_interested: 0.0005 + (f.authorMarkedNotInterested ? 0.05 : 0),
    block_author: 0.0001,
    mute_author: 0.0001,
    report: 0.00005,
    not_dwelled: clamp01(0.45 - 0.1 * f.affinity),
    cont_dwell_time: 2 + Math.min(20, f.long ? 8 : 3),
    cont_click_dwell_time: f.hasLink ? 0.03 * 3 : 0, // P(open link) x ~3s,
  };
}
