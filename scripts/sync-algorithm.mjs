#!/usr/bin/env node
// Rebuilds data/algorithm-versions.json from the public xai-org/x-algorithm
// repository: for every upstream commit that touched the ranking parameter
// files, read the parameter defaults and record the ones this app ranks with.
//
// Usage: node scripts/sync-algorithm.mjs   (set GITHUB_TOKEN to avoid rate limits)
// It only reads public data. Nothing is written upstream.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseParams, RANKING_KEYS } from '../src/ranking/params-parser.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'xai-org/x-algorithm';
const FILES = ['home-mixer/params/param.rs', 'vm-ranker/params.rs'];
const NOTES_URL = 'https://raw.githubusercontent.com/fitzyracing1/x-algorithm-changelog/main/site/entries.json';

const headers = { 'User-Agent': 'universal-social-sync', Accept: 'application/vnd.github+json' };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function json(url) {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.json();
}
async function text(url) {
  const r = await fetch(url, { headers: { 'User-Agent': headers['User-Agent'] } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.text();
}

async function listCommits() {
  const seen = new Map();
  for (const path of FILES) {
    for (let page = 1; page < 10; page++) {
      const batch = await json(`https://api.github.com/repos/${REPO}/commits?path=${encodeURIComponent(path)}&per_page=100&page=${page}`);
      for (const c of batch) seen.set(c.sha, { sha: c.sha, date: c.commit.committer.date, message: c.commit.message.split('\n')[0] });
      if (batch.length < 100) break;
    }
  }
  return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date));
}

async function main() {
  const commits = await listCommits();
  console.log(`upstream commits touching ranking params: ${commits.length}`);
  let notes = {};
  try {
    const data = JSON.parse(await text(NOTES_URL));
    for (const e of data.entries) notes[e.sha] = { title: e.summary?.title, bullets: (e.summary?.bullets || []).slice(0, 4) };
  } catch (err) { console.warn('changelog notes unavailable:', err.message); }

  const versions = [];
  let prev = null;
  for (const c of commits) {
    const params = {};
    for (const f of FILES) {
      const src = await text(`https://raw.githubusercontent.com/${REPO}/${c.sha}/${f}`);
      if (src) Object.assign(params, Object.fromEntries(Object.entries(parseParams(src)).filter(([k]) => !(k in params))));
    }
    const values = {};
    for (const k of RANKING_KEYS) if (k in params) values[k] = params[k];
    const changes = [];
    if (prev) {
      for (const k of new Set([...Object.keys(prev), ...Object.keys(values)])) {
        if (prev[k] !== values[k]) changes.push({ key: k, old: prev[k] ?? null, new: values[k] ?? null });
      }
    }
    if (!prev || changes.length) {
      versions.push({
        sha: c.sha, short: c.sha.slice(0, 7), date: c.date,
        url: `https://github.com/${REPO}/commit/${c.sha}`,
        note: notes[c.sha] || null,
        changes, values,
      });
    }
    prev = values;
    process.stdout.write('.');
  }
  const out = {
    generated_at: new Date().toISOString(),
    source: `https://github.com/${REPO}`,
    source_license: 'Apache-2.0',
    files: FILES,
    head: commits.at(-1)?.sha,
    versions: versions.reverse(),
  };
  const dest = join(ROOT, 'data', 'algorithm-versions.json');
  writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
  console.log(`\nwrote ${out.versions.length} ranking versions to data/algorithm-versions.json`);
}

main().catch((e) => { console.error(e); process.exit(1); });
