// Excludes, then scores the job records of feeds.mjs by filters.json. Every point and every exclusion carries a reason.
//
// Why: the feeds give 100+ jobs an hour and 3 of them are front-end ones; Ivan reads only
// the shortlist, so each line of it has to say why it is there.

export const REASON = Object.freeze({
  STOP_LIST: 'stop-list',
  LEVEL: 'level',
  NOT_FRONT_END: 'not-front-end',
  SALARY_LOW: 'salary-low',
  TOO_OLD: 'too-old',
  NOT_REMOTE: 'not-remote',
});
export const POINT = Object.freeze({
  LEAD: 'lead',
  SENIOR: 'senior',
  FRONT_END_TITLE: 'frontEndTitle',
  REACT: 'react',
  TYPESCRIPT: 'typescript',
  REMOTE: 'remote',
  SALARY: 'salary',
});
export const REASON_LABEL = Object.freeze({
  [REASON.STOP_LIST]: 'стоп-лист',
  [REASON.LEVEL]: 'рівень junior, middle, intern або trainee',
  [REASON.NOT_FRONT_END]: 'не фронтенд',
  [REASON.SALARY_LOW]: 'зарплата нижче порогу',
  [REASON.TOO_OLD]: 'старша за ліміт днів',
  [REASON.NOT_REMOTE]: 'не віддалено',
});
export const POINT_LABEL = Object.freeze({
  [POINT.LEAD]: 'lead',
  [POINT.SENIOR]: 'senior',
  [POINT.FRONT_END_TITLE]: 'фронтенд у назві',
  [POINT.REACT]: 'React',
  [POINT.TYPESCRIPT]: 'TypeScript',
  [POINT.REMOTE]: 'віддалено',
  [POINT.SALARY]: 'зарплата від порогу',
});

const DAY_MS = 24 * 60 * 60 * 1000;
// React, ReactJS, React.js, React Native; not Reactivation, reactive or reactivity
const REACT = /\breact(?:js)?\b/i;
const TYPESCRIPT = /typescript/i;

const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @returns {RegExp} one of the words, standing alone (not inside a longer word), any case */
export function wordsPattern(words) {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
}

function stopTerm(job, stopList) {
  const haystack = [job.title, job.company ?? '', job.link, job.text].join('\n').toLowerCase();
  return stopList.find(term => haystack.includes(term.toLowerCase()));
}

function exclusions(job, filters, words, now) {
  const out = [];
  const term = stopTerm(job, filters.stopList);
  if (term !== undefined) out.push({ reason: REASON.STOP_LIST, detail: term });
  if (words.low.test(job.title) && !words.lead.test(job.title) && !words.senior.test(job.title)) {
    out.push({ reason: REASON.LEVEL, detail: job.title.match(words.low)[0] });
  }
  if (!words.frontEnd.test(job.title) && !filters.frontEndCategories.includes(job.category)) {
    out.push({ reason: REASON.NOT_FRONT_END, detail: job.category ?? '' });
  }
  const floor = filters.salaryFloorUsd;
  if (floor !== null && job.salary !== null && job.salary.max !== null && job.salary.max < floor) {
    out.push({ reason: REASON.SALARY_LOW, detail: `$${job.salary.max}` });
  }
  const age = job.published === null ? 0 : now - Date.parse(job.published);
  if (age > filters.maxAgeDays * DAY_MS) {
    out.push({ reason: REASON.TOO_OLD, detail: `${Math.floor(age / DAY_MS)} дн.` });
  }
  if (filters.requireRemote && !job.remote) out.push({ reason: REASON.NOT_REMOTE, detail: '' });
  return out;
}

function points(job, filters, words) {
  const body = `${job.title}\n${job.text}`;
  const floor = filters.salaryFloorUsd;
  const top = job.salary === null ? null : (job.salary.max ?? job.salary.min);
  const earned = [
    [POINT.LEAD, words.lead.test(job.title)],
    [POINT.SENIOR, words.senior.test(job.title)],
    [POINT.FRONT_END_TITLE, words.frontEnd.test(job.title)],
    [POINT.REACT, REACT.test(body)],
    [POINT.TYPESCRIPT, TYPESCRIPT.test(body)],
    [POINT.REMOTE, job.remote],
    [POINT.SALARY, floor !== null && top !== null && top >= floor],
  ];
  return earned.filter(([, won]) => won).map(([point]) => ({ point, weight: filters.weights[point] }));
}

/** @returns {{lead: RegExp, senior: RegExp, low: RegExp, frontEnd: RegExp}} the word lists of filters.json as patterns */
export function compileWords(filters) {
  return {
    lead: wordsPattern(filters.levelWords.lead),
    senior: wordsPattern(filters.levelWords.senior),
    low: wordsPattern(filters.levelWords.low),
    frontEnd: wordsPattern(filters.frontEndWords),
  };
}

/** @returns {{job: object, exclusions: object[], points: object[], score: number}} exclusions first, then the points */
export function scoreJob(job, filters, now, words = compileWords(filters)) {
  const found = exclusions(job, filters, words, now);
  const won = points(job, filters, words);
  return { job, exclusions: found, points: won, score: won.reduce((sum, p) => sum + p.weight, 0) };
}

/**
 * @returns {{shortlist: object[], excluded: object[], below: object[], perReason: Record<string, number>}}
 *   the shortlist ranked by score, then by the newest date
 */
export function scoreAll(jobs, filters, now) {
  const words = compileWords(filters);
  const scored = jobs.map(job => scoreJob(job, filters, now, words));
  const excluded = scored.filter(s => s.exclusions.length > 0);
  const kept = scored.filter(s => s.exclusions.length === 0);
  const newest = s => Date.parse(s.job.published ?? '') || 0;
  const shortlist = kept
    .filter(s => s.score >= filters.minScore)
    .sort((a, b) => b.score - a.score || newest(b) - newest(a));
  const perReason = Object.fromEntries(Object.values(REASON).map(reason => [reason, 0]));
  for (const s of excluded) for (const e of s.exclusions) perReason[e.reason] += 1;
  return { shortlist, excluded, below: kept.filter(s => s.score < filters.minScore), perReason };
}
