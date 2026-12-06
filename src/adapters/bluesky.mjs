// Bluesky, read-only, through the public AppView (no account, no keys).
import { getJson, hasUrl } from './util.mjs';

const APPVIEW = 'https://public.api.bsky.app/xrpc';
export const WHATS_HOT = 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/whats-hot';

export function normalizeBluesky(item) {
  const p = item.post;
  const rkey = p.uri.split('/').pop();
  const embedType = p.embed?.$type || '';
  return {
    id: `bsky:${p.uri}`,
    source: 'bluesky',
    externalId: p.uri,
    url: `https://bsky.app/profile/${p.author.handle}/post/${rkey}`,
    authorKey: `bsky:${p.author.did}`,
    authorHandle: `${p.author.handle}@bluesky`,
    authorName: p.author.displayName || p.author.handle,
    text: p.record?.text || '',
    createdAt: Date.parse(p.record?.createdAt || p.indexedAt) || Date.now(),
    replyTo: p.record?.reply?.parent?.uri ? `bsky:${p.record.reply.parent.uri}` : null,
    counts: { likes: p.likeCount || 0, replies: p.replyCount || 0, reposts: (p.repostCount || 0) + (p.quoteCount || 0) },
    hasLink: embedType.includes('external') || hasUrl(p.record?.text || ''),
    hasMedia: embedType.includes('images') || embedType.includes('video'),
  };
}

export const bluesky = {
  id: 'bluesky',
  network: 'Bluesky',
  status: 'live',
  readOnly: true,
  needsKeys: false,
  description: 'Reads public Bluesky posts from public.api.bsky.app: one account\'s posts (actor) or a public feed (feed, default "whats-hot").',
  options: { actor: 'handle or DID, e.g. bsky.app', feed: 'feed generator at:// URI (used when no actor)', limit: '1-100, default 25' },
  async fetch(opts = {}, { fetch: fetchImpl = globalThis.fetch } = {}) {
    const limit = Math.min(100, Math.max(1, Number(opts.limit) || 25));
    const url = opts.actor
      ? `${APPVIEW}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(opts.actor)}&limit=${limit}&filter=posts_no_replies`
      : `${APPVIEW}/app.bsky.feed.getFeed?feed=${encodeURIComponent(opts.feed || WHATS_HOT)}&limit=${limit}`;
    const data = await getJson(fetchImpl, url);
    return (data.feed || []).filter((i) => i.post?.record?.text).map(normalizeBluesky);
  },
};
