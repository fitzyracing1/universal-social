// Builds the text that would go out on X. Third-party posts from other
// networks are never copied as if they were yours: they go out as a short
// quoted excerpt + "via @author on <network>" + a link to the original.

export const X_MAX = 280;
const URL_RE = /https?:\/\/\S+/g;

/** Approximate X weighted length (twitter-text v3: URLs = 23, wide chars = 2). */
export function xLength(text) {
  let n = 0;
  const withoutUrls = text.replace(URL_RE, () => { n += 23; return ''; });
  for (const ch of withoutUrls) {
    const cp = ch.codePointAt(0);
    const narrow = cp <= 4351 || (cp >= 8192 && cp <= 8205) || (cp >= 8208 && cp <= 8223) || (cp >= 8242 && cp <= 8247);
    n += narrow ? 1 : 2;
  }
  return n;
}

/** Short quote, not a full copy, of someone else's post. */
export const EXCERPT_MAX = 140;
function clip(t, n) { const c = t.replace(/\s+/g, ' ').trim(); return c.length <= n ? c : c.slice(0, n - 1).trimEnd() + '…'; }

function fitExcerpt(excerpt, build) {
  let ex = excerpt.replace(/\s+/g, ' ').trim();
  while (ex.length && xLength(build(ex)) > X_MAX) ex = ex.slice(0, Math.max(0, ex.length - 10)).trimEnd() + '…';
  return build(ex);
}

const NETWORK = { bluesky: 'Bluesky', mastodon: 'Mastodon', local: 'universal-social' };

/** Text + attribution for queueing a post. owner = the account that posts on X. */
export function composeForX(post, ownerKey) {
  if (post.source === 'local' && post.authorKey === ownerKey) {
    if (xLength(post.text) > X_MAX) throw new Error(`post is ${xLength(post.text)} characters; X allows ${X_MAX}`);
    return { kind: 'original', text: post.text, attribution: null, sourceUrl: null };
  }
  const network = NETWORK[post.source] || post.source;
  // No leading "@": on X that would mention an unrelated X account.
  const who = post.authorHandle.replace(/@bluesky$/, '').replace(/^@+/, '');
  if (post.source !== 'local' && !post.url) throw new Error('external post has no source URL, so it cannot be shared with attribution');
  const attribution = `${who} on ${network}`;
  const tail = post.url ? `\n\nvia ${attribution}\n${post.url}` : `\n\nvia ${attribution}`;
  const text = fitExcerpt(clip(post.text, EXCERPT_MAX), (ex) => `“${ex}”${tail}`);
  return { kind: 'share', text, attribution, sourceUrl: post.url };
}

/** Text for an x-algorithm changelog entry, in the style of @XAlgoChangelog. */
export function composeChangelog(version, prettyKey) {
  const date = version.date.slice(0, 10);
  const changes = version.changes.map((c) => `${prettyKey(c.key)} ${fmt(c.old)}→${fmt(c.new)}`);
  const head = `x-algorithm ${version.short} (${date}) ranking change:`;
  const link = `\n${version.url}`;
  let body = '';
  for (const ch of changes) {
    const next = body ? `${body}, ${ch}` : ch;
    if (xLength(`${head}\n${next}…${link}`) > X_MAX) { body += '…'; break; }
    body = next;
  }
  if (!body) body = version.note?.title || 'parameters re-synced';
  return { kind: 'changelog', text: `${head}\n${body}${link}`, attribution: 'xai-org/x-algorithm', sourceUrl: version.url };
}

const fmt = (v) => (v === null || v === undefined ? 'none' : String(v));
