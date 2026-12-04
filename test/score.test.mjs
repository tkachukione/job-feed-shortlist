import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SOURCE, parseFeed } from '../feeds.mjs';
import { POINT, POINT_LABEL, REASON, REASON_LABEL, compileWords, scoreAll, scoreJob, wordsPattern } from '../score.mjs';

const read = name => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
const FILTERS = JSON.parse(read('../filters.example.json'));
const NOW = Date.parse('2026-11-25T15:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const jobs = [
  ...parseFeed(read('./fixtures/djinni-rss-20261125.xml'), SOURCE.DJINNI),
  ...parseFeed(read('./fixtures/dou-frontend-rss-20261125.xml'), SOURCE.DOU),
];
const withFilters = extra => ({ ...FILTERS, ...extra });
const job = extra => ({
  key: 'k', id: 'djinni-1', source: SOURCE.DJINNI, title: 'Senior Frontend Developer', company: null, link: 'https://djinni.co/jobs/1-a/',
  published: new Date(NOW - DAY).toISOString(), category: 'Other', salary: null, remote: false, text: '', ...extra,
});
const reasons = s => s.exclusions.map(e => e.reason);
const pointsOf = s => s.points.map(p => p.point);

test('filters.json: the defaults of the brief', () => {
  assert.equal(FILTERS.maxAgeDays, 14);
  assert.equal(FILTERS.salaryFloorUsd, null);
  assert.deepEqual(FILTERS.stopList, []);
  assert.equal(FILTERS.requireRemote, false);
  assert.deepEqual(Object.keys(FILTERS.weights).sort(), Object.values(POINT).sort());
  assert.deepEqual(Object.keys(REASON_LABEL).sort(), Object.values(REASON).sort());
  assert.deepEqual(Object.keys(POINT_LABEL).sort(), Object.values(POINT).sort());
});

test('the fixtures: djinni-900100 is shortlisted, Lead and Senior front-end jobs with React or TypeScript lead', () => {
  const result = scoreAll(jobs, FILTERS, NOW);
  const ids = result.shortlist.map(s => s.job.id);
  assert.ok(ids.includes('djinni-900100'));
  assert.deepEqual(ids.slice(0, 7), ['dou-500107', 'dou-500113', 'djinni-900117', 'dou-500111', 'djinni-900100', 'dou-500106', 'dou-500110']);
  const words = compileWords(FILTERS);
  for (const s of jobs.map(j => scoreJob(j, FILTERS, NOW))) {
    const ranked = (words.lead.test(s.job.title) || words.senior.test(s.job.title)) && words.frontEnd.test(s.job.title);
    const stack = pointsOf(s).includes(POINT.REACT) || pointsOf(s).includes(POINT.TYPESCRIPT);
    if (ranked && stack && s.exclusions.length === 0) assert.ok(ids.includes(s.job.id), s.job.id);
  }
  assert.equal(result.shortlist.length + result.excluded.length + result.below.length, jobs.length);
  assert.deepEqual(result.perReason, {
    [REASON.STOP_LIST]: 0, [REASON.LEVEL]: 11, [REASON.NOT_FRONT_END]: 97, [REASON.SALARY_LOW]: 0, [REASON.TOO_OLD]: 1, [REASON.NOT_REMOTE]: 0,
  });
  assert.ok(result.below.every(s => s.score < FILTERS.minScore && s.exclusions.length === 0));
  assert.ok(result.shortlist.every(s => s.score >= FILTERS.minScore));
});

test('djinni-900100: its points, each with its weight', () => {
  const s = scoreJob(jobs.find(j => j.id === 'djinni-900100'), FILTERS, NOW);
  assert.deepEqual(s.exclusions, []);
  assert.deepEqual(s.points, [
    { point: POINT.SENIOR, weight: 2 }, { point: POINT.FRONT_END_TITLE, weight: 2 }, { point: POINT.REACT, weight: 2 }, { point: POINT.TYPESCRIPT, weight: 1 },
  ]);
  assert.equal(s.score, 7);
});

test('the shortlist ties go to the newest job, a job without a date last', () => {
  const a = job({ id: 'a', published: new Date(NOW - 3 * DAY).toISOString() });
  const b = job({ id: 'b', published: new Date(NOW - DAY).toISOString() });
  const c = job({ id: 'c', published: null });
  const top = job({ id: 't', title: 'Lead Frontend Developer', published: new Date(NOW - 5 * DAY).toISOString() });
  const f = withFilters({ minScore: 4 });
  assert.deepEqual(scoreAll([c, a, top, b], f, NOW).shortlist.map(s => s.job.id), ['t', 'b', 'a', 'c']);
  assert.deepEqual(scoreAll([job({ title: 'Senior Frontend' })], withFilters({ minScore: 4 }), NOW).shortlist.length, 1);
  assert.deepEqual(scoreAll([job({ title: 'Senior Frontend' })], withFilters({ minScore: 5 }), NOW).below.length, 1);
});

test('stop-list: title, company, link or text, any case', () => {
  const f = withFilters({ stopList: ['AcMe'] });
  for (const extra of [{ title: 'Senior Frontend acme' }, { company: 'ACME' }, { link: 'https://x/acme/' }, { text: 'about Acme' }]) {
    const s = scoreJob(job(extra), f, NOW);
    assert.deepEqual(s.exclusions, [{ reason: REASON.STOP_LIST, detail: 'AcMe' }], JSON.stringify(extra));
  }
  assert.deepEqual(reasons(scoreJob(job({ category: 'acme' }), f, NOW)), []);
  assert.deepEqual(reasons(scoreJob(job(), withFilters({ stopList: ['nothing', 'frontend'] }), NOW)), [REASON.STOP_LIST]);
});

test('level: junior, middle, intern, trainee, also in Ukrainian, unless senior or lead', () => {
  for (const title of ['Junior Frontend', 'Middle Frontend', 'Intern Frontend', 'Trainee Frontend', 'Джуніор фронтенд', 'Стажер Frontend', 'мідл frontend']) {
    const s = scoreJob(job({ title }), FILTERS, NOW);
    assert.deepEqual(reasons(s), [REASON.LEVEL], title);
    assert.equal(s.exclusions[0].detail, title.split(' ')[0]);
  }
  for (const title of ['Middle / Senior Frontend', 'Middle/Lead Frontend', 'Frontend Middleware', 'Juniors Frontend']) {
    assert.deepEqual(reasons(scoreJob(job({ title }), FILTERS, NOW)), [], title);
  }
  assert.deepEqual(reasons(scoreJob(job({ title: 'Frontend', text: 'junior' }), FILTERS, NOW)), []);
});

test('front end: a word in the title or a front-end category', () => {
  assert.deepEqual(reasons(scoreJob(job({ title: 'Senior Java Developer' }), FILTERS, NOW)), [REASON.NOT_FRONT_END]);
  assert.deepEqual(scoreJob(job({ title: 'Senior Java Developer' }), FILTERS, NOW).exclusions[0].detail, 'Other');
  assert.deepEqual(scoreJob(job({ title: 'Senior Java Developer', category: null }), FILTERS, NOW).exclusions[0].detail, '');
  assert.deepEqual(reasons(scoreJob(job({ title: 'Senior Developer', category: 'React.js' }), FILTERS, NOW)), []);
  assert.deepEqual(reasons(scoreJob(job({ title: 'Senior Developer', category: 'Front End' }), FILTERS, NOW)), []);
  assert.deepEqual(reasons(scoreJob(job({ title: 'Senior Developer', text: 'react frontend' }), FILTERS, NOW)), [REASON.NOT_FRONT_END]);
  for (const title of ['Front-end dev', 'Front End dev', 'фронтенд розробник', 'Vue.js dev', 'Next.js dev', 'React dev']) {
    assert.deepEqual(reasons(scoreJob(job({ title }), FILTERS, NOW)), [], title);
  }
  assert.deepEqual(reasons(scoreJob(job({ title: 'Reactor engineer' }), FILTERS, NOW)), [REASON.NOT_FRONT_END]);
});

test('salary floor: only a known maximum under the floor excludes; a top at or above the floor earns a point', () => {
  const f = withFilters({ salaryFloorUsd: 3000 });
  const s = salary => scoreJob(job({ salary }), f, NOW);
  assert.deepEqual(s({ min: 600, max: 2800 }).exclusions, [{ reason: REASON.SALARY_LOW, detail: '$2800' }]);
  assert.deepEqual(reasons(s({ min: 600, max: 3000 })), []);
  assert.ok(pointsOf(s({ min: 600, max: 3000 })).includes(POINT.SALARY));
  assert.ok(!pointsOf(s({ min: 600, max: 2999 })).includes(POINT.SALARY));
  assert.deepEqual(reasons(s({ min: 1000, max: null })), []);
  assert.ok(!pointsOf(s({ min: 1000, max: null })).includes(POINT.SALARY));
  assert.ok(pointsOf(s({ min: 3000, max: null })).includes(POINT.SALARY));
  assert.deepEqual(reasons(s(null)), []);
  assert.ok(!pointsOf(s(null)).includes(POINT.SALARY));
  assert.deepEqual(reasons(scoreJob(job({ salary: { min: 1, max: 2 } }), FILTERS, NOW)), []);
  assert.ok(!pointsOf(scoreJob(job({ salary: { min: 9000, max: 9000 } }), FILTERS, NOW)).includes(POINT.SALARY));
  assert.equal(s({ min: 3000, max: 4000 }).points.find(p => p.point === POINT.SALARY).weight, FILTERS.weights.salary);
});

test('age: older than maxAgeDays excludes, exactly maxAgeDays does not, no date does not', () => {
  const at = ms => scoreJob(job({ published: new Date(NOW - ms).toISOString() }), FILTERS, NOW);
  assert.deepEqual(reasons(at(14 * DAY)), []);
  assert.deepEqual(at(14 * DAY + 1000).exclusions, [{ reason: REASON.TOO_OLD, detail: '14 дн.' }]);
  assert.deepEqual(at(20 * DAY + 1000).exclusions[0].detail, '20 дн.');
  assert.deepEqual(reasons(scoreJob(job({ published: null }), FILTERS, NOW)), []);
  assert.deepEqual(reasons(scoreJob(job({ published: new Date(NOW - 3 * DAY).toISOString() }), withFilters({ maxAgeDays: 2 }), NOW)), [REASON.TOO_OLD]);
});

test('requireRemote', () => {
  const f = withFilters({ requireRemote: true });
  assert.deepEqual(scoreJob(job(), f, NOW).exclusions, [{ reason: REASON.NOT_REMOTE, detail: '' }]);
  assert.deepEqual(reasons(scoreJob(job({ remote: true }), f, NOW)), []);
  assert.deepEqual(reasons(scoreJob(job(), FILTERS, NOW)), []);
});

test('points: lead, senior and front end from the title; React and TypeScript from the title or the text; remote', () => {
  assert.deepEqual(pointsOf(scoreJob(job({ title: 'Lead Frontend' }), FILTERS, NOW)), [POINT.LEAD, POINT.FRONT_END_TITLE]);
  assert.deepEqual(pointsOf(scoreJob(job({ title: 'Frontend', text: 'lead senior' }), FILTERS, NOW)), [POINT.FRONT_END_TITLE]);
  assert.deepEqual(pointsOf(scoreJob(job({ title: 'Senior Developer', category: 'React.js', text: 'REACT and TypeScript', remote: true }), FILTERS, NOW)),
    [POINT.SENIOR, POINT.REACT, POINT.TYPESCRIPT, POINT.REMOTE]);
  assert.deepEqual(pointsOf(scoreJob(job({ title: 'Senior TypeScript React Frontend' }), FILTERS, NOW)),
    [POINT.SENIOR, POINT.FRONT_END_TITLE, POINT.REACT, POINT.TYPESCRIPT]);
  assert.deepEqual(pointsOf(scoreJob(job({ title: 'Frontend', text: 'Preact' }), FILTERS, NOW)), [POINT.FRONT_END_TITLE]);
  const all = scoreJob(job({ title: 'Lead Senior Frontend', text: 'React TypeScript', remote: true, salary: { min: 1, max: 5000 } }), withFilters({ salaryFloorUsd: 100 }), NOW);
  assert.equal(all.score, 3 + 2 + 2 + 2 + 1 + 1 + 1);
  const weighted = scoreJob(job({ title: 'Lead Frontend' }), withFilters({ weights: { ...FILTERS.weights, lead: 10 } }), NOW);
  assert.deepEqual(weighted.points, [{ point: POINT.LEAD, weight: 10 }, { point: POINT.FRONT_END_TITLE, weight: 2 }]);
  assert.equal(weighted.score, 12);
});

test('React is a whole word: ReactJS, React.js and React Native count; reactivation, reactive, reactivity do not', () => {
  const hasReact = text => pointsOf(scoreJob(job({ title: 'Frontend', text }), FILTERS, NOW)).includes(POINT.REACT);
  for (const text of ['React', 'ReactJS', 'React.js', 'React Native', 'with react, TS', '(REACTJS)']) assert.ok(hasReact(text), text);
  for (const text of ['Reactivation', 'reactivation campaigns', 'reactive forms', 'Vue reactivity', 'Reactor', 'Preact', 'reactjsx']) {
    assert.ok(!hasReact(text), text);
  }
});

test('wordsPattern: whole words, any case, regex characters taken literally', () => {
  const p = wordsPattern(['next.js', 'c++', 'лід']);
  assert.ok(p.test('Senior NEXT.JS dev'));
  assert.ok(!p.test('nextxjs'));
  assert.ok(p.test('c++ dev'));
  assert.ok(p.test('Лід розробник'));
  assert.ok(!p.test('лідер'));
  assert.ok(!p.test('a2лід'));
  assert.ok(!p.test('next.js2'));
});
