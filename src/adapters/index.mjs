// Adapter layer, following fitzyracing1/universal-adapter: the ranking loop
// stays the same and only the adapter changes. Every adapter turns a network's
// posts into one NormalizedPost shape. All adapters here are READ-ONLY; the
// only thing that ever writes to an outside network is src/publisher (X), and
// only from the approval queue.
//
// NormalizedPost = {
//   id, source, externalId, url, authorKey, authorHandle, authorName,
//   text, createdAt (ms), replyTo, counts: { likes, replies, reposts },
//   hasLink, hasMedia
// }
import { bluesky } from './bluesky.mjs';
import { mastodon } from './mastodon.mjs';
import { local } from './local.mjs';
import { x } from './x.mjs';

export const ADAPTERS = { local, bluesky, mastodon, x };

export function getAdapter(id) {
  const a = ADAPTERS[id];
  if (!a) throw new Error(`unknown adapter "${id}". Available: ${Object.keys(ADAPTERS).join(', ')}`);
  return a;
}

export function describeAdapters() {
  return Object.values(ADAPTERS).map((a) => ({
    id: a.id, network: a.network, status: a.status, readOnly: a.readOnly,
    needsKeys: a.needsKeys, description: a.description, options: a.options,
  }));
}

export { hasUrl, stripHtml, getJson } from './util.mjs';
