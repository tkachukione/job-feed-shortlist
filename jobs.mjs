#!/usr/bin/env node
// The job search CLI: `collect` reads the two feeds into data/jobs.jsonl, `score` writes shortlist.md for Ivan.
//
// A run makes no model call, logs in nowhere and opens only the two feed URLs below.
//
// Usage: node --use-system-ca jobs.mjs collect [--root <dir>]
//        node jobs.mjs score [--root <dir>]
// The root holds filters.json, data/jobs.jsonl and shortlist.md; by default it is the folder of this file.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE, parseFeed } from './feeds.mjs';
import { POINT_LABEL, REASON, REASON_LABEL, scoreAll } from './score.mjs';

export const COMMAND = Object.freeze({ COLLECT: 'collect', SCORE: 'score' });
export const FEEDS = Object.freeze([
  Object.freeze({ source: SOURCE.DJINNI, url: 'https://djinni.co/jobs/rss/' }),
  Object.freeze({ source: SOURCE.DOU, url: 'https://jobs.dou.ua/vacancies/feeds/?category=Front%20End' }),
]);
export const USER_AGENT = 'job-search/0.1';
export const TIMEOUT_MS = 20_000;

const USAGE = 'usage: jobs.mjs collect|score [--root <dir>]';
const STORE = join('data', 'jobs.jsonl');
const SHORTLIST = 'shortlist.md';
const FILTERS = 'filters.json';

/** A request the tool will not carry out; its message is the reason, shown as is. */
export class Refusal extends Error {}

/** @returns {Promise<string>} the body of one feed URL; `fetchImpl` and `timeoutMs` are replaced in the tests */
export async function fetchText(url, fetchImpl = fetch, timeoutMs = TIMEOUT_MS) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** @returns {{jobs: object[], broken: number}} the store, a line that is not a job record counted and skipped */
export function readStore(path) {
  if (!existsSync(path)) return { jobs: [], broken: 0 };
  const jobs = [];
  let broken = 0;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      const job = JSON.parse(line);
      if (typeof job?.key !== 'string') throw new Error('no key');
      jobs.push(job);
    } catch {
      broken += 1;
    }
  }
  return { jobs, broken };
}

function parseArgs(argv) {
  const rest = [];
  let root = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== '--root') {
      rest.push(argv[i]);
      continue;
    }
    root = argv[i + 1];
    i += 1;
    if (root === undefined) throw new Refusal('--root needs a folder');
  }
  return { rest, root };
}

async function collect(root, deps) {
  const path = join(root, STORE);
  const { jobs, broken } = readStore(path);
  const seen = new Set(jobs.map(job => job.key));
  const stored = jobs.map(job => job.source);
  const firstSeen = new Date(deps.now).toISOString();
  mkdirSync(dirname(path), { recursive: true });
  const lines = [];
  let code = 0;
  for (const { source, url } of FEEDS) {
    let read;
    try {
      read = parseFeed(await deps.fetchText(url), source);
    } catch (error) {
      lines.push(`${source}: помилка читання (${error.message})`);
      code = 1;
      continue;
    }
    const fresh = read.filter(job => !seen.has(job.key) && seen.add(job.key));
    for (const job of fresh) appendFileSync(path, `${JSON.stringify({ ...job, firstSeen })}\n`);
    stored.push(...fresh.map(job => job.source));
    const total = stored.filter(s => s === source).length;
    lines.push(`${source}: прочитано ${read.length}, нових ${fresh.length}, у сховищі ${total}`);
  }
  if (broken > 0) lines.push(`зіпсованих рядків у сховищі пропущено: ${broken}`);
  return { out: lines.join('\n'), code };
}

const pad = n => String(n).padStart(2, '0');

function localDate(iso) {
  if (iso === null) return 'без дати';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** @returns {string} a salary of feeds.mjs in words */
export function salaryText(salary) {
  if (salary === null) return 'не вказано';
  if (salary.min === null) return `до $${salary.max}`;
  if (salary.max === null) return `від $${salary.min}`;
  return `$${salary.min}–${salary.max}`;
}

function entry(s, n) {
  const reasons = s.points.map(p => `${POINT_LABEL[p.point]} +${p.weight}`).join(', ');
  return [
    `${n}. **${s.job.title}**`,
    `   - джерело: ${s.job.source} · дата: ${localDate(s.job.published)}`,
    `   - бали: ${s.score} (${reasons})`,
    `   - зарплата: ${salaryText(s.job.salary)}`,
    `   - віддалено: ${s.job.remote ? 'так' : 'ні'}`,
    `   - id: ${s.job.id}`,
    `   - ${s.job.link}`,
  ].join('\n');
}

/** @returns {string} shortlist.md: the numbered entries, then the counts */
export function renderShortlist(result, total, filters, now) {
  const entries = result.shortlist.map((s, i) => entry(s, i + 1)).join('\n');
  const reasons = Object.values(REASON).map(r => `  - ${REASON_LABEL[r]}: ${result.perReason[r]}`);
  return [
    '# Вакансії: короткий список',
    '',
    `Оновлено ${localDate(new Date(now).toISOString())}. Поріг балів: ${filters.minScore}.`,
    '',
    entries || 'Жодна вакансія не пройшла фільтри.',
    '',
    '## Підсумок',
    '',
    `- усього вакансій: ${total}`,
    `- у списку: ${result.shortlist.length}`,
    `- нижче порогу балів: ${result.below.length}`,
    `- виключено: ${result.excluded.length}, за причинами (одна вакансія може мати кілька):`,
    ...reasons,
  ].join('\n');
}

function score(root, deps) {
  const filters = JSON.parse(readFileSync(join(root, FILTERS), 'utf8'));
  const { jobs, broken } = readStore(join(root, STORE));
  const result = scoreAll(jobs, filters, deps.now);
  const path = join(root, SHORTLIST);
  writeFileSync(path, `${renderShortlist(result, jobs.length, filters, deps.now)}\n`);
  const lines = [`усього ${jobs.length}, у списку ${result.shortlist.length}, виключено ${result.excluded.length}: ${path}`];
  if (broken > 0) lines.push(`зіпсованих рядків у сховищі пропущено: ${broken}`);
  return { out: lines.join('\n'), code: 0 };
}

/**
 * @param {string[]} argv
 * @param {{ fetchText?: (url: string) => Promise<string>, now?: number }} deps the network and the clock
 * @returns {Promise<{ out: string, code: number }>}
 */
export async function main(argv, deps = {}) {
  const { rest, root } = parseArgs(argv);
  const ctx = { fetchText: deps.fetchText ?? fetchText, now: deps.now ?? Date.now() };
  const dir = root ?? dirname(fileURLToPath(import.meta.url));
  if (rest[0] === COMMAND.COLLECT) return collect(dir, ctx);
  if (rest[0] === COMMAND.SCORE) return score(dir, ctx);
  throw new Refusal(USAGE);
}

// CLI only on a direct run; a test that imports this file is never main.
const entryPath = String(process.argv[1] ?? '');
if (entryPath === fileURLToPath(import.meta.url)) {
  try {
    const { out, code } = await main(process.argv.slice(2));
    console.log(out);
    process.exitCode = code;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`jobs: ${error.message}`);
    process.exitCode = 1;
  }
}
