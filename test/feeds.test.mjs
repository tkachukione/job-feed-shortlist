import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DOU_CATEGORY, SOURCE, decodeEntities, htmlToText, parseFeed, parseItem, parseSalary, unwrap } from '../feeds.mjs';

const fixture = name => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
const djinni = parseFeed(fixture('djinni-rss-20261125.xml'), SOURCE.DJINNI);
const dou = parseFeed(fixture('dou-frontend-rss-20261125.xml'), SOURCE.DOU);
const byId = (list, id) => list.find(job => job.id === id);

test('every item of both fixtures becomes a record', () => {
  assert.equal(djinni.length, 100);
  assert.equal(dou.length, 25);
});

test('a Djinni record', () => {
  const job = djinni[0];
  assert.deepEqual(Object.keys(job), ['key', 'id', 'source', 'title', 'company', 'link', 'published', 'category', 'salary', 'remote', 'text']);
  assert.equal(job.id, 'djinni-900100');
  assert.equal(job.key, 'https://djinni.co/jobs/900100-senior-react-developer/');
  assert.equal(job.link, job.key);
  assert.equal(job.source, SOURCE.DJINNI);
  assert.equal(job.title, 'Senior React developer');
  assert.equal(job.company, null);
  assert.equal(job.published, '2026-11-25T14:37:15.000Z');
  assert.equal(job.category, 'React.js');
  assert.equal(job.salary, null);
  assert.equal(job.remote, false);
  assert.match(job.text, /^Project Description:\nWe are looking/);
  assert.match(job.text, /\n- 5\+ years as a web-developer\n- Strong commercial experience with React, TypeScript, JavaScript\n/);
  assert.doesNotMatch(job.text, /[<>]|&nbsp;|&amp;/);
});

test('a DOU record: company from the link slug, the key without the query, the fixed category', () => {
  const job = byId(dou, 'dou-500101');
  assert.equal(job.title, 'Frontend Developer в Acme Widgets, $600–2800');
  assert.equal(job.company, 'acme-widgets');
  assert.equal(job.key, 'https://jobs.dou.ua/companies/acme-widgets/vacancies/500101/');
  assert.equal(job.link, `${job.key}?utm_source=jobsrss`);
  assert.equal(job.category, DOU_CATEGORY);
  assert.equal(DOU_CATEGORY, 'Front End');
  assert.deepEqual(job.salary, { min: 600, max: 2800 });
  assert.equal(job.remote, false);
  assert.equal(byId(dou, 'dou-500104').company, 'orbit-works');
});

test('remote: «віддалено» in the title or «remote» in the text', () => {
  assert.equal(byId(dou, 'dou-500107').remote, true);
  assert.equal(byId(djinni, 'djinni-900117').remote, true);
  assert.doesNotMatch(byId(djinni, 'djinni-900117').title, /віддалено/i);
  const item = word => `<title>Dev</title><link>https://djinni.co/jobs/1-a/</link><description>${word}</description>`;
  assert.equal(parseItem(item('Fully Remote work'), SOURCE.DJINNI).remote, true);
  assert.equal(parseItem(item('remoteness'), SOURCE.DJINNI).remote, false);
  assert.equal(parseItem(item('office'), SOURCE.DJINNI).remote, false);
  const titled = '<title>Dev, Віддалено</title><link>https://djinni.co/jobs/1-a/</link>';
  assert.equal(parseItem(titled, SOURCE.DJINNI).remote, true);
});

test('salary from the title only', () => {
  assert.deepEqual(parseSalary('Dev, $600–2800'), { min: 600, max: 2800 });
  assert.deepEqual(parseSalary('Dev, $600 - $2800'), { min: 600, max: 2800 });
  assert.deepEqual(parseSalary('Dev, від $5000'), { min: 5000, max: null });
  assert.deepEqual(parseSalary('Dev, Від $5000'), { min: 5000, max: null });
  assert.deepEqual(parseSalary('Dev, до $4000'), { min: null, max: 4000 });
  assert.deepEqual(parseSalary('Dev, До $4000'), { min: null, max: 4000 });
  assert.equal(parseSalary('Dev, 5000 грн'), null);
  assert.equal(parseSalary('Dev'), null);
  const item = '<title>Dev</title><link>https://djinni.co/jobs/1-a/</link><description>від $9000</description>';
  assert.equal(parseItem(item, SOURCE.DJINNI).salary, null);
});

test('entities are decoded in one pass, numeric ones too', () => {
  assert.equal(decodeEntities('a &amp;lt; b &lt;i&gt; &quot;q&quot; &apos;s&apos; &#8212; &#x41;&#X42; &nbsp;|'), 'a &lt; b <i> "q" \'s\' — AB  |');
  assert.equal(decodeEntities('&AMP; &unknown;'), '& &unknown;');
});

test('CDATA is kept as written, text around it is decoded', () => {
  assert.equal(unwrap('<![CDATA[a &amp; <b>]]>'), 'a &amp; <b>');
  assert.equal(unwrap('<![cdata[a &amp; b]]>'), '<![cdata[a & b]]>');
  assert.equal(unwrap('x &amp; <![CDATA[&lt;]]> y &lt; <![CDATA[z]]>!'), 'x & &lt; y < z!');
  const item = '<title><![CDATA[Lead & Co]]></title><link>https://djinni.co/jobs/7-a/</link><description><![CDATA[<p>One</p><p>Two</p>]]></description>';
  const job = parseItem(item, SOURCE.DJINNI);
  assert.equal(job.title, 'Lead & Co');
  assert.equal(job.text, 'One\nTwo');
  assert.equal(job.id, 'djinni-7');
});

test('HTML becomes plain text: blocks on lines, list items with a dash, no tags', () => {
  const html = '<h3><strong>About</strong></h3><div>A&nbsp;&nbsp;b</div><ul><li class="x">one</li><li>two</li></ul><p>x<br>y<br/>z<br />w</p><table><tr><td>c</td></tr></table><ol><li>n</li></ol>tail &lt;b&gt;';
  assert.equal(htmlToText(html), 'About\nA b\n- one\n- two\nx\ny\nz\nw\nc\n- n\ntail <b>');
  assert.equal(htmlToText('<h1>a</h1><h6>b</h6><link>c'), 'a\nb\nc');
  assert.equal(htmlToText('<P>a</P><BR>b<UL><LI>c</LI></UL>'), 'a\nb\n- c');
  assert.equal(htmlToText('<lix>a</lix>b'), 'ab');
});

test('a record without a pubDate, category, or id number', () => {
  const job = parseItem('<title>  A \n B </title><link> https://djinni.co/jobs/x-a/?q=1 </link><category/>', SOURCE.DJINNI);
  assert.equal(job.title, 'A B');
  assert.equal(job.key, 'https://djinni.co/jobs/x-a/');
  assert.equal(job.id, null);
  assert.equal(job.published, null);
  assert.equal(job.category, null);
  assert.equal(job.text, '');
  const garbage = parseItem('<title>A</title><link>https://jobs.dou.ua/x</link><pubDate>soon</pubDate>', SOURCE.DOU);
  assert.equal(garbage.published, null);
  assert.equal(garbage.company, null);
  assert.equal(garbage.id, null);
  assert.equal(parseItem('<title>A</title><link>https://djinni.co/companies/acme/x</link>', SOURCE.DJINNI).company, null);
  assert.equal(parseItem('<title>A</title><link>https://jobs.dou.ua/vacancies/55/</link>', SOURCE.DJINNI).id, null);
});

test('a feed keeps only items with a link', () => {
  const xml = '<rss><item><title>A</title></item><item><title>B</title><link>https://djinni.co/jobs/2-b/</link></item></rss>';
  assert.deepEqual(parseFeed(xml, SOURCE.DJINNI).map(job => job.title), ['B']);
  assert.equal(parseFeed('<rss></rss>', SOURCE.DJINNI).length, 0);
  // XML names are case-sensitive: <ITEM> is not an RSS item
  assert.equal(parseFeed('<rss><ITEM><title>C</title><link>https://djinni.co/jobs/3-c/</link></ITEM></rss>', SOURCE.DJINNI).length, 0);
});
