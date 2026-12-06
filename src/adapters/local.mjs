// Native posts written inside universal-social (stored only in the local DB).
import { hasUrl } from './util.mjs';
import { randomUUID } from 'node:crypto';

export function makeLocalPost({ user, text, replyTo = null, now = Date.now() }) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('post text is empty');
  if (clean.length > 2000) throw new Error('post text is longer than 2000 characters');
  const id = `local:${randomUUID()}`;
  return {
    id, source: 'local', externalId: null, url: null,
    authorKey: user.key, authorHandle: user.handle, authorName: user.name,
    text: clean, createdAt: now, replyTo, counts: { likes: 0, replies: 0, reposts: 0 },
    hasLink: hasUrl(clean), hasMedia: false,
  };
}

export const local = {
  id: 'local',
  network: 'universal-social (this machine)',
  status: 'live',
  readOnly: false,
  needsKeys: false,
  description: 'Native posts written with compose_post. Stored only in the local SQLite file; nothing leaves the machine unless you queue and approve it for X.',
  options: {},
  async fetch() { return []; }, // local posts are already in the DB
};
