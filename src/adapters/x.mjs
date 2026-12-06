// X as an INPUT network is not implemented in v1 (reading needs a paid X API
// tier). The interface is here so it can be added without touching ranking.
// X as the OUTPUT network lives in src/publisher/x.mjs.
export const x = {
  id: 'x',
  network: 'X',
  status: 'interface only (not implemented)',
  readOnly: true,
  needsKeys: true,
  description: 'Placeholder for reading X timelines with an X API bearer token. Not implemented in v1.',
  options: { username: 'X username (future)' },
  async fetch() {
    throw new Error('the X read adapter is not implemented yet; use bluesky or mastodon, or add it in src/adapters/x.mjs');
  },
};
