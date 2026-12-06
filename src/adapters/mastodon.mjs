// Mastodon, read-only, through any instance's public API (no account, no keys).
import { getJson, hasUrl, stripHtml } from './util.mjs';

export function normalizeMastodon(s, instance) {
  const acct = s.account.acct.includes('@') ? s.account.acct : `${s.account.acct}@${instance}`;
  const text = stripHtml(s.content || '');
  return {
    id: `mastodon:${s.uri || s.url}`,
    source: 'mastodon',
    externalId: s.uri || s.id,
    url: s.url || s.uri,
    authorKey: `mastodon:${acct}`,
    authorHandle: `${acct}`,
    authorName: s.account.display_name || s.account.username,
    text,
    createdAt: Date.parse(s.created_at) || Date.now(),
    replyTo: s.in_reply_to_id ? `mastodon-reply:${s.in_reply_to_id}` : null,
    counts: { likes: s.favourites_count || 0, replies: s.replies_count || 0, reposts: s.reblogs_count || 0 },
    hasLink: !!s.card || hasUrl(text),
    hasMedia: (s.media_attachments || []).length > 0,
  };
}

export const mastodon = {
  id: 'mastodon',
  network: 'Mastodon',
  status: 'live',
  readOnly: true,
  needsKeys: false,
  description: 'Reads public Mastodon posts: a hashtag timeline (tag) or one account (account) on an instance.',
  options: { instance: 'default mastodon.social', tag: 'hashtag without #', account: 'username on that instance', limit: '1-40, default 20' },
  async fetch(opts = {}, { fetch: fetchImpl = globalThis.fetch } = {}) {
    const instance = String(opts.instance || 'mastodon.social').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!/^[a-z0-9.-]+$/i.test(instance)) throw new Error('instance must be a plain host name');
    const limit = Math.min(40, Math.max(1, Number(opts.limit) || 20));
    let url;
    if (opts.account) {
      const acc = await getJson(fetchImpl, `https://${instance}/api/v1/accounts/lookup?acct=${encodeURIComponent(opts.account)}`);
      url = `https://${instance}/api/v1/accounts/${acc.id}/statuses?limit=${limit}&exclude_replies=true&exclude_reblogs=true`;
    } else {
      url = `https://${instance}/api/v1/timelines/tag/${encodeURIComponent(opts.tag || 'opensource')}?limit=${limit}`;
    }
    const data = await getJson(fetchImpl, url);
    return data.filter((s) => s.visibility === 'public' || !s.visibility).map((s) => normalizeMastodon(s, instance)).filter((p) => p.text);
  },
};
