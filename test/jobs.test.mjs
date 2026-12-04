import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMAND, FEEDS, Refusal, TIMEOUT_MS, USER_AGENT, fetchText, main, readStore, salaryText } from '../jobs.mjs';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const XML = Object.freeze({
  [FEEDS[0].url]: readFileSync(here('./fixtures/djinni-rss-20261125.xml'), 'utf8'),
  [FEEDS[1].url]: readFileSync(here('./fixtures/dou-frontend-rss-20261125.xml'), 'utf8'),
});
const NOW = Date.parse('2026-11-25T15:00:00Z');

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'job-search-test-'));
  copyFileSync(here('../filters.example.json'), join(root, 'filters.json'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function feeds(calls, body = url => XML[url]) {
  return async url => {
    calls.push(url);
    return body(url);
  };
}

const storePath = root => join(root, 'data', 'jobs.jsonl');

test('the two feeds and the request headers', async () => {
  assert.deepEqual(FEEDS.map(f => f.url), ['https://djinni.co/jobs/rss/', 'https://jobs.dou.ua/vacancies/feeds/?category=Front%20End']);
  assert.deepEqual(FEEDS.map(f => f.source), ['djinni', 'dou']);
  assert.equal(USER_AGENT, 'job-search/0.1');
  assert.equal(TIMEOUT_MS, 20000);
  assert.deepEqual(Object.values(COMMAND), ['collect', 'score']);
  const seen = [];
  const fake = async (url, init) => {
    seen.push({ url, init });
    return { ok: true, status: 200, text: async () => 'body' };
  };
  assert.equal(await fetchText('https://djinni.co/jobs/rss/', fake), 'body');
  assert.equal(seen[0].url, 'https://djinni.co/jobs/rss/');
  assert.deepEqual(seen[0].init.headers, { 'User-Agent': 'job-search/0.1' });
  assert.ok(seen[0].init.signal instanceof AbortSignal);
  await assert.rejects(fetchText('u', async () => ({ ok: false, status: 503, text: async () => '' })), /HTTP 503/);
});

test('the timeout aborts a hanging feed', async () => {
  const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const started = Date.now();
  await assert.rejects(fetchText('u', hang, 50), { name: 'TimeoutError' });
  assert.ok(Date.now() - started < 5000);
  const seen = [];
  await fetchText('u', async (url, init) => {
    seen.push(init.signal.aborted);
    return { ok: true, text: async () => '' };
  });
  assert.deepEqual(seen, [false]);
});

test('collect: the first run stores every job with firstSeen, the second adds nothing', async t => {
  const root = tempRoot(t);
  const calls = [];
  const first = await main(['collect', '--root', root], { fetchText: feeds(calls), now: NOW });
  assert.deepEqual(first, {
    out: 'djinni: прочитано 100, нових 100, у сховищі 100\ndou: прочитано 25, нових 25, у сховищі 25',
    code: 0,
  });
  assert.deepEqual(calls, FEEDS.map(f => f.url));
  const { jobs, broken } = readStore(storePath(root));
  assert.equal(broken, 0);
  assert.equal(jobs.length, 125);
  assert.ok(jobs.every(job => job.firstSeen === '2026-11-25T15:00:00.000Z'));
  assert.equal(new Set(jobs.map(job => job.key)).size, 125);
  assert.equal(jobs[0].id, 'djinni-900100');
  const second = await main(['collect', '--root', root], { fetchText: feeds([]), now: NOW + 1000 });
  assert.equal(second.out, 'djinni: прочитано 100, нових 0, у сховищі 100\ndou: прочитано 25, нових 0, у сховищі 25');
  assert.equal(readStore(storePath(root)).jobs.length, 125);
});

test('collect: a key seen twice in one read is stored once; only new keys are appended', async t => {
  const root = tempRoot(t);
  const item = n => `<item><title>Senior React ${n}</title><link>https://djinni.co/jobs/${n}-a/?x=${Math.random()}</link></item>`;
  const body = url => (url === FEEDS[0].url ? `<rss>${item(1)}${item(1)}${item(2)}</rss>` : '<rss></rss>');
  const out = await main(['collect', '--root', root], { fetchText: feeds([], body), now: NOW });
  assert.equal(out.out, 'djinni: прочитано 3, нових 2, у сховищі 2\ndou: прочитано 0, нових 0, у сховищі 0');
  const more = url => (url === FEEDS[0].url ? `<rss>${item(2)}${item(3)}</rss>` : `<rss>${item(4).replace('djinni.co/jobs', 'jobs.dou.ua/vacancies')}</rss>`);
  const again = await main(['collect', '--root', root], { fetchText: feeds([], more), now: NOW + 5000 });
  assert.equal(again.out, 'djinni: прочитано 2, нових 1, у сховищі 3\ndou: прочитано 1, нових 1, у сховищі 1');
  const { jobs } = readStore(storePath(root));
  assert.deepEqual(jobs.map(j => j.id), ['djinni-1', 'djinni-2', 'djinni-3', 'dou-4']);
  assert.deepEqual(jobs.map(j => j.firstSeen.slice(17, 19)), ['00', '00', '05', '05']);
  assert.ok(readFileSync(storePath(root), 'utf8').endsWith('}\n'));
});

test('collect: a broken store line is counted and skipped, a failed feed is reported and the other one still read', async t => {
  const root = tempRoot(t);
  await main(['collect', '--root', root], { fetchText: feeds([]), now: NOW });
  appendFileSync(storePath(root), 'not json\n{"no":"key"}\nnull\n\n   \n');
  const fail = url => {
    if (url === FEEDS[0].url) throw new Error('offline');
    return XML[url];
  };
  const out = await main(['collect', '--root', root], { fetchText: feeds([], fail), now: NOW });
  assert.deepEqual(out, {
    out: 'djinni: помилка читання (offline)\ndou: прочитано 25, нових 0, у сховищі 25\nзіпсованих рядків у сховищі пропущено: 3',
    code: 1,
  });
  assert.deepEqual(readStore(storePath(root)), { jobs: readStore(storePath(root)).jobs, broken: 3 });
  assert.equal(readStore(storePath(root)).jobs.length, 125);
  assert.deepEqual(readStore(join(root, 'none.jsonl')), { jobs: [], broken: 0 });
});

test('score: shortlist.md in Ukrainian, djinni-900100 in it, then the counts', async t => {
  const root = tempRoot(t);
  await main(['collect', '--root', root], { fetchText: feeds([]), now: NOW });
  const out = await main(['score', '--root', root], { now: NOW });
  assert.equal(out.code, 0);
  assert.equal(out.out, `усього 125, у списку 15, виключено 101: ${join(root, 'shortlist.md')}`);
  const md = readFileSync(join(root, 'shortlist.md'), 'utf8');
  assert.ok(md.startsWith('# Вакансії: короткий список\n\nОновлено 2026-11-25. Поріг балів: 5.\n\n1. **Lead Frontend Engineer в Northwind Labs, віддалено**\n'));
  assert.ok(md.includes([
    '5. **Senior React developer**',
    '   - джерело: djinni · дата: 2026-11-25',
    '   - бали: 7 (senior +2, фронтенд у назві +2, React +2, TypeScript +1)',
    '   - зарплата: не вказано',
    '   - віддалено: ні',
    '   - id: djinni-900100',
    '   - https://djinni.co/jobs/900100-senior-react-developer/',
    '6. **',
  ].join('\n')));
  assert.ok(md.includes('   - зарплата: $2500–3500\n   - віддалено: так\n'));
  assert.ok(md.includes('15. **Lead Game Developer'));
  assert.ok(md.endsWith([
    '## Підсумок',
    '',
    '- усього вакансій: 125',
    '- у списку: 15',
    '- нижче порогу балів: 9',
    '- виключено: 101, за причинами (одна вакансія може мати кілька):',
    '  - стоп-лист: 0',
    '  - рівень junior, middle, intern або trainee: 11',
    '  - не фронтенд: 97',
    '  - зарплата нижче порогу: 0',
    '  - старша за ліміт днів: 1',
    '  - не віддалено: 0',
    '',
  ].join('\n')));
});

test('score: an empty store, a broken line, a job without a date', async t => {
  const root = tempRoot(t);
  const empty = await main(['score', '--root', root], { now: NOW });
  assert.equal(empty.out, `усього 0, у списку 0, виключено 0: ${join(root, 'shortlist.md')}`);
  assert.ok(readFileSync(join(root, 'shortlist.md'), 'utf8').includes('Поріг балів: 5.\n\nЖодна вакансія не пройшла фільтри.\n\n## Підсумок'));
  const job = { key: 'k', id: 'djinni-1', source: 'djinni', title: 'Lead React Frontend', company: null, link: 'https://djinni.co/jobs/1-a/', published: null, category: null, salary: { min: 5000, max: null }, remote: true, text: '' };
  await main(['collect', '--root', root], { fetchText: async () => '<rss></rss>', now: NOW });
  appendFileSync(storePath(root), `${JSON.stringify(job)}\n{broken\n`);
  const out = await main(['score', '--root', root], { now: NOW });
  assert.equal(out.out, `усього 1, у списку 1, виключено 0: ${join(root, 'shortlist.md')}\nзіпсованих рядків у сховищі пропущено: 1`);
  const md = readFileSync(join(root, 'shortlist.md'), 'utf8');
  assert.ok(md.includes('   - джерело: djinni · дата: без дати\n   - бали: 8 (lead +3, фронтенд у назві +2, React +2, віддалено +1)\n'));
  assert.ok(md.includes('   - зарплата: від $5000\n'));
});

test('salary in words', () => {
  assert.equal(salaryText(null), 'не вказано');
  assert.equal(salaryText({ min: 600, max: 2800 }), '$600–2800');
  assert.equal(salaryText({ min: 5000, max: null }), 'від $5000');
  assert.equal(salaryText({ min: null, max: 4000 }), 'до $4000');
});

test('arguments: an unknown command or a bare --root is refused, --root may come first', async () => {
  await assert.rejects(main([], { now: NOW }), Refusal);
  await assert.rejects(main(['send'], { now: NOW }), /usage: jobs\.mjs collect\|score \[--root <dir>\]/);
  await assert.rejects(main(['score', '--root'], { now: NOW }), /--root needs a folder/);
  const calls = [];
  const out = await main(['collect', '--root', join(tmpdir(), 'job-search-missing-'+process.pid)], { fetchText: async url => { calls.push(url); throw new Error('stop'); }, now: NOW });
  assert.equal(out.code, 1);
  assert.equal(calls.length, 2);
  rmSync(join(tmpdir(), 'job-search-missing-'+process.pid), { recursive: true, force: true });
  const scored = await main(['--root', join(tmpdir(), 'nope'), 'score'], { now: NOW }).catch(error => error);
  assert.equal(scored.code, 'ENOENT');
  assert.match(scored.path, /nope/);
});
