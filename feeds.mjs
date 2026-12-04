// Reads the two job feeds (Djinni, DOU) without a library: RSS items into plain job records.
//
// Why: the tool polls public feeds and filters the jobs itself, because the Djinni feed filters are not reliable.
//
// A record: { key, id, source, title, company, link, published, category, salary, remote, text }.
// `key` is the link without its query; it is the identity of a job in the store.

export const SOURCE = Object.freeze({ DJINNI: 'djinni', DOU: 'dou' });

// DOU items carry no category; the DOU feed is already the Front End category
export const DOU_CATEGORY = 'Front End';

const ID_NUMBER = Object.freeze({
  [SOURCE.DJINNI]: /\/jobs\/(\d+)/,
  [SOURCE.DOU]: /\/vacancies\/(\d+)/,
});
const DOU_COMPANY = /\/companies\/([^/]+)\//;
const ITEM = /<item>([\s\S]*?)<\/item>/g;
const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
const ENTITY = /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi;
const NAMED = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' });
const SALARY_RANGE = /\$(\d+)\s*[–-]\s*\$?(\d+)/;
const SALARY_FROM = /від\s*\$(\d+)/i;
const SALARY_UP_TO = /до\s*\$(\d+)/i;
const REMOTE_TITLE = /віддалено/i;
const REMOTE_TEXT = /\bremote\b/i;
const BLOCK_END = /<\/(?:p|div|h[1-6]|li|ul|ol|tr)>|<br\s*\/?>/gi;
const LIST_ITEM = /<li(?:\s[^>]*)?>/gi;
const ANY_TAG = /<[^>]+>/g;

const oneLine = text => text.replace(/\s+/g, ' ').trim();

/** @returns {string} the text with XML and HTML entities decoded in one pass, so `&amp;lt;` stays `&lt;` */
export function decodeEntities(text) {
  return text.replace(ENTITY, (whole, name) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
    if (lower.startsWith('#')) return String.fromCodePoint(Number(lower.slice(1)));
    return NAMED[lower] ?? whole;
  });
}

/** @returns {string} element content: CDATA sections kept as written, the rest entity-decoded */
export function unwrap(raw) {
  let out = '';
  let from = 0;
  for (const m of raw.matchAll(CDATA)) {
    out += decodeEntities(raw.slice(from, m.index)) + m[1];
    from = m.index + m[0].length;
  }
  return out + decodeEntities(raw.slice(from));
}

/** @returns {string} description HTML as plain text, one block per line, list items as «- » */
export function htmlToText(html) {
  const bare = html.replace(LIST_ITEM, '\n- ').replace(BLOCK_END, '\n').replace(ANY_TAG, '');
  return decodeEntities(bare).split('\n').map(oneLine).filter(Boolean).join('\n');
}

function tag(item, name) {
  const m = item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? unwrap(m[1]) : '';
}

/** @returns {{min: number|null, max: number|null}|null} the USD salary named in a title */
export function parseSalary(title) {
  const range = title.match(SALARY_RANGE);
  if (range) return { min: Number(range[1]), max: Number(range[2]) };
  const from = title.match(SALARY_FROM);
  if (from) return { min: Number(from[1]), max: null };
  const upTo = title.match(SALARY_UP_TO);
  if (upTo) return { min: null, max: Number(upTo[1]) };
  return null;
}

function category(item, source) {
  if (source === SOURCE.DOU) return DOU_CATEGORY;
  return tag(item, 'category').trim() || null;
}

function company(link, source) {
  if (source !== SOURCE.DOU) return null;
  const m = link.match(DOU_COMPANY);
  return m ? m[1] : null;
}

function published(raw) {
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** @returns {object} one job record from the inner XML of an `<item>` */
export function parseItem(item, source) {
  const link = tag(item, 'link').trim();
  const title = oneLine(tag(item, 'title'));
  const text = htmlToText(tag(item, 'description'));
  const number = link.match(ID_NUMBER[source]);
  return {
    key: link.split('?')[0],
    id: number ? `${source}-${number[1]}` : null,
    source,
    title,
    company: company(link, source),
    link,
    published: published(tag(item, 'pubDate')),
    category: category(item, source),
    salary: parseSalary(title),
    remote: REMOTE_TITLE.test(title) || REMOTE_TEXT.test(text),
    text,
  };
}

/** @returns {object[]} every item of a feed that has a link */
export function parseFeed(xml, source) {
  return [...xml.matchAll(ITEM)].map(m => parseItem(m[1], source)).filter(job => job.link !== '');
}
