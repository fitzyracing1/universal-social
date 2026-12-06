# How ranking works

The feed is shaped like `home-mixer` in
[xai-org/x-algorithm](https://github.com/xai-org/x-algorithm) (Apache-2.0).
`why_this` prints every stage for any post.

1. **Sources.** In-network: posts by accounts you follow (local or imported),
   plus posts reposted by people you follow. Out-of-network: every other
   stored post, from any network. Replies are shown in threads, not as feed
   roots.
2. **Filters**, named after `home-mixer/filters/*.rs`:
   `self_tweet_filter`, `age_filter` (default 30 days here),
   `author_socialgraph_filter` (muted accounts),
   `viewer_muted_keyword_filter`, `not_interested_feedback`, and
   `retweet_deduplication_filter`.
3. **Scoring.** The additive value model from `xai-value-model/scoring.rs`:
   `weighted = Σ prediction[head] × weight[head]`, with the mutual-follow
   reply/dwell boosts and the vqv / post_unexplored gates, then
   `offset_score()`. The weights are the **real upstream defaults** at the
   pinned commit (`data/algorithm-versions.json`).
4. **Post-fusion multipliers.** Author diversity
   `(1 − floor) × decay^k + floor` for the k-th post by the same author, and
   the out-of-network factor (`rust_home_mixer_oon_weight_factor`).
5. **Selection.** Top-K by final score.

## What is not X's algorithm

The weights multiply *predicted probabilities* (P(like), P(reply), expected
dwell seconds…). On X those come from the Phoenix transformer, which is not
public. Here they come from `src/ranking/predict.mjs`, a small heuristic using
only local signals: whether you follow or mutually follow the author, how
often you liked them, the post's engagement counts, freshness, links, media,
and question marks. It is a stand-in so the real weights have something to
multiply. It does not reproduce X's ranking of any real post.

Also not implemented: candidate retrieval models, the Grok-based safety
labels, DPP diversity re-ranking, video heads, ads, and the multiplicative
value-model mode (off by default upstream).

## Versions and the changelog

`npm run sync-algorithm` walks every upstream commit that touched
`home-mixer/params/param.rs` or `vm-ranker/params.rs`, reads the parameter
defaults, and keeps one version per commit where a ranking parameter changed.
Plain-English titles come from
[fitzyracing1/x-algorithm-changelog](https://github.com/fitzyracing1/x-algorithm-changelog)
(the same source as @XAlgoChangelog) when it has a note for that commit.

- `algo_changelog` lists every change (old → new).
- `pin_version` fixes which version the feed ranks with.
- `algo_compare --from <old>` ranks the same candidates under both versions
  and shows how each post moved.
