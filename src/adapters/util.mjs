// Shared helpers for adapters.
export function hasUrl(text) { return /https?:\/\/\S+/.test(text); }

export function stripHtml(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p>/gi, '\n\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').trim();
}

export async function getJson(fetchImpl, url) {
  const r = await fetchImpl(url, { headers: { 'User-Agent': 'universal-social (read-only adapter)', Accept: 'application/json' } });
  if (!r.ok) throw new Error(`GET ${url} -> HTTP ${r.status}`);
  return r.json();
}
