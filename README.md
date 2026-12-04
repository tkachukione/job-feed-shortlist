# job-feed-shortlist

Reads the public Djinni and DOU job RSS feeds and writes a short, ranked list of senior and lead front-end jobs.
Every job on the list says why it is there, and every job that was dropped says why it was dropped.
Node 24, plain ES modules, no npm packages.

## Problem

The Djinni feed returns about a hundred new jobs at a time across every profession, and only a handful of them are
front-end roles. The site's own feed filters do not narrow it reliably, so reading the feed by hand means scrolling
past QA, sales, data and design jobs to find the three that matter.

## Why it matters

A shortlist is only useful if you can trust it. A black-box "match score" hides why a good job was dropped, so you
end up re-reading the raw feed anyway. Here each decision carries a reason you can check in one line, and the rules
live in one JSON file you can edit.

## How it works

1. **Collect** ([`jobs.mjs`](jobs.mjs#L16)): reads the two feed URLs, parses RSS without a library
   ([`feeds.mjs`](feeds.mjs#L114)), and appends only jobs it has not seen before to `data/jobs.jsonl`.
   The identity of a job is its link without the query string.
2. **Filter** ([`score.mjs`](score.mjs#L58)): excludes a job for a stop-list word, a junior/middle/intern level
   (unless the title also says senior or lead), a title or category that is not front-end, a salary under the floor,
   an age over `maxAgeDays`, or a missing remote option when `requireRemote` is on. Each exclusion keeps its reason
   and the detail that triggered it (the word, the category, the age in days).
3. **Score** ([`score.mjs`](score.mjs#L80)): adds weighted points for lead, senior, a front-end word in the title,
   React, TypeScript, remote and salary. Each point is listed next to the job.
4. **Rank and write** ([`score.mjs`](score.mjs#L117)): keeps jobs at or above `minScore`, sorts by score, then by
   the newest date, and writes `shortlist.md` with the counts per exclusion reason at the end.

The CLI output and `shortlist.md` are in Ukrainian, because the tool was written for a Ukrainian-speaking reader;
the code, comments and tests are in English.

## Demo

A real run on the synthetic test feeds (made-up companies and titles in the shape of the real feeds), with the
network and the clock injected through `main`:

```sh
mkdir demo && cp filters.example.json demo/filters.json
node --input-type=module -e "$(cat <<'EOF'
import { readFileSync } from 'node:fs';
import { FEEDS, main } from './jobs.mjs';
const now = Date.parse('2026-11-25T15:00:00Z');
const files = ['djinni-rss-20261125.xml', 'dou-frontend-rss-20261125.xml'];
const xml = Object.fromEntries(FEEDS.map((feed, i) => [feed.url, readFileSync(`test/fixtures/${files[i]}`, 'utf8')]));
console.log((await main(['collect', '--root', 'demo'], { fetchText: async url => xml[url], now })).out);
console.log((await main(['score', '--root', 'demo'], { now })).out);
EOF
)"
```

Output:

```text
djinni: прочитано 100, нових 100, у сховищі 100
dou: прочитано 25, нових 25, у сховищі 25
усього 125, у списку 15, виключено 101: demo\shortlist.md
```

`demo/shortlist.md` (shortened):

```markdown
# Вакансії: короткий список

Оновлено 2026-11-25. Поріг балів: 5.

1. **Lead Frontend Engineer в Northwind Labs, віддалено**
   - джерело: dou · дата: 2026-11-23
   - бали: 9 (lead +3, фронтенд у назві +2, React +2, TypeScript +1, віддалено +1)
   - зарплата: не вказано
   - віддалено: так
   - id: dou-500107
   - https://jobs.dou.ua/companies/northwind-labs/vacancies/500107/?utm_source=jobsrss
2. **Lead Front-end Engineer в Red Kite Digital, віддалено**
   - джерело: dou · дата: 2026-11-19
   - бали: 9 (lead +3, фронтенд у назві +2, React +2, TypeScript +1, віддалено +1)
   - зарплата: не вказано
   - віддалено: так
   - id: dou-500113
   - https://jobs.dou.ua/companies/red-kite-digital/vacancies/500113/?utm_source=jobsrss
...
## Підсумок

- усього вакансій: 125
- у списку: 15
- нижче порогу балів: 9
- виключено: 101, за причинами (одна вакансія може мати кілька):
  - стоп-лист: 0
  - рівень junior, middle, intern або trainee: 11
  - не фронтенд: 97
  - зарплата нижче порогу: 0
  - старша за ліміт днів: 1
  - не віддалено: 0
```

## How to run

```sh
cp filters.example.json filters.json   # then edit the weights and word lists
node jobs.mjs collect                  # reads both feeds into data/jobs.jsonl
node jobs.mjs score                    # writes shortlist.md
```

Both commands take `--root <dir>` to keep `filters.json`, `data/` and `shortlist.md` somewhere else.
Behind a TLS-intercepting proxy, add `--use-system-ca` to the `node` call of `collect`.

With Docker, the image holds only the code; your `filters.json`, `data/` and `shortlist.md` stay in a mounted folder:

```sh
docker build --tag job-feed-shortlist .
mkdir -p work && cp filters.example.json work/filters.json
docker run --rm --user "$(id -u):$(id -g)" --volume "$PWD/work:/data" job-feed-shortlist collect --root /data
docker run --rm --user "$(id -u):$(id -g)" --volume "$PWD/work:/data" job-feed-shortlist score --root /data
```

## Tests

```sh
node --test
```

32 tests cover the RSS parser (entities, CDATA, HTML to text, salary, remote), every exclusion and point, ranking
ties, the store (duplicates, broken lines, a failed feed) and the Ukrainian shortlist text. They use the fixtures in
`test/fixtures/` and temporary folders only: no test opens the network. CI on GitHub Actions runs the same command
on Node 24, and its docker job builds the image, runs the same tests inside it and checks that `score` writes a
shortlist from the image.

## Key decisions and tradeoffs

- **No npm packages.** RSS here is a small, stable subset; a hand-written parser ([`feeds.mjs`](feeds.mjs)) is
  about 120 lines, has no supply chain, and the tests pin its behaviour. The cost: it is not a general XML parser.
- **Two feed URLs only** ([`FEEDS`](jobs.mjs#L16)). The tool never logs in, submits forms, drives a browser or
  follows links to job pages. It reads exactly what the public feeds publish.
- **Injected `fetchText` and `now`** ([`main`](jobs.mjs#L168)). The network and the clock are parameters, so the
  tests replay saved feeds at a fixed time and the demo above runs offline.
- **Keep live runs rare.** DOU's site rules (point 2.5) forbid automated access beyond what they publish, so
  `collect` is meant to be run by hand now and then, not on a tight schedule.
- **Exclusions before points, and both always computed.** A dropped job still shows what it would have scored, so a
  rule that is too strict is easy to spot.
- **Whole-word matching** ([`wordsPattern`](score.mjs#L49), [`REACT`](score.mjs#L43)): "Reactivation" earns no
  React point and "Middleware" is not a middle-level job.

## License

MIT, see [LICENSE](LICENSE).
