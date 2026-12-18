// Matching and ranking sections: the same code for `kura search`, the server's search API and the search of a
// static build, which runs it in the browser. Plain JavaScript without Node: keep it that way. Types: rank.d.ts.
//
// Every section is matched as text: a word of the query must appear in the section (its body or its headings) or in
// its page (title, path, tags and type). Japanese and other text without spaces matches anywhere; a word that starts
// with a letter or digit must start a word in the text ("cach" finds "cache", not "ocache"). Sections that contain
// every word are ranked with BM25F: the title, headings, tags and path count more than the body, and only the body
// is weighed against its length, so a short section does not win on its title alone.

const FILTERS = ["tag", "type", "in", "after", "before"];
const TOKEN = new RegExp(`(-?)(?:(${FILTERS.join("|")}):)?(?:"([^"]*)"?|(\\S+))`, "gu");
const DATE = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;
const SPACES = /\s+/gu;

/** NFKC, lower case, whitespace runs as one space: full-width and half-width letters and digits match alike. */
export function normalize(s) {
  return s.normalize("NFKC").toLowerCase().replace(SPACES, " ").trim();
}

export class QueryError extends Error {}

export function parseQuery(q) {
  const query = {
    terms: [],
    not: [],
    tags: [],
    notTags: [],
    types: [],
    notTypes: [],
    within: [],
    notWithin: [],
    after: "",
    before: "",
  };
  for (const m of q.matchAll(TOKEN)) {
    const [, minus, filter, quoted, bare] = m;
    const value = normalize(quoted ?? bare ?? "");
    if (!value || value === "-") continue;
    const neg = minus === "-";
    if (filter === "after" || filter === "before") {
      if (!DATE.test(value)) throw new QueryError(`${filter}: wants a date like 2026-12-01, not ${value}`);
      query[filter] = value;
    } else if (filter === "tag") {
      (neg ? query.notTags : query.tags).push(value.replace(/^#/, ""));
    } else if (filter === "type") {
      (neg ? query.notTypes : query.types).push(value);
    } else if (filter === "in") {
      (neg ? query.notWithin : query.within).push(value.replace(/^\/+/, ""));
    } else {
      (neg ? query.not : query.terms).push(value);
    }
  }
  return query;
}

/** Whether the query asks for anything: words, or a filter. */
export function isEmpty(q) {
  return ![
    q.terms,
    q.not,
    q.tags,
    q.notTags,
    q.types,
    q.notTypes,
    q.within,
    q.notWithin,
    [q.after, q.before].filter(Boolean),
  ].some((list) => list.length);
}

function hasTag(page, tag) {
  return page.tags.some((t) => {
    const n = normalize(t).replace(/^#/, "");
    return n === tag || n.startsWith(`${tag}/`);
  });
}

/** Whether the page is in the folder w: root/folder, or a folder of any root. */
function within(where, w) {
  const dir = w.endsWith("/") ? w : `${w}/`;
  const rel = where.slice(where.indexOf("/") + 1);
  return where === w || where.startsWith(dir) || rel.startsWith(dir);
}

function keep(page, q) {
  const where = normalize(page.path);
  const type = normalize(page.type);
  return (
    q.tags.every((t) => hasTag(page, t)) &&
    !q.notTags.some((t) => hasTag(page, t)) &&
    (!q.types.length || q.types.includes(type)) &&
    !q.notTypes.includes(type) &&
    (!q.within.length || q.within.some((w) => within(where, w))) &&
    !q.notWithin.some((w) => within(where, w)) &&
    (!q.after || page.date >= q.after) &&
    (!q.before || page.date < q.before)
  );
}

// ---------------------------------------------------------------- text fields

const isAlnum = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x7a); // after toLowerCase
const isUpper = (c) => c >= 0x41 && c <= 0x5a;
const isLower = (c) => c >= 0x61 && c <= 0x7a;

/** A field of a page or a section, as written (NFKC) and normalized. */
export class Field {
  constructor(text) {
    this.text = text.normalize("NFKC");
    this.norm = this.text.toLowerCase();
    /** Whether positions in norm are positions in text (lower case rarely changes the length). */
    this.aligned = this.norm.length === this.text.length;
  }

  /** Where term starts in the text, or -1. A term that starts with a letter or digit must start a word. */
  find(term, from = 0) {
    const word = isAlnum(term.charCodeAt(0));
    for (let i = this.norm.indexOf(term, from); i >= 0; i = this.norm.indexOf(term, i + 1)) {
      if (!word || i === 0 || !isAlnum(this.norm.charCodeAt(i - 1))) return i;
      // camelCase: "Hook" in "useHook" starts a word
      if (this.aligned && isLower(this.text.charCodeAt(i - 1)) && isUpper(this.text.charCodeAt(i))) return i;
    }
    return -1;
  }

  count(term, max = 50) {
    let n = 0;
    for (let i = this.find(term); i >= 0 && n < max; i = this.find(term, i + 1)) n++;
    return n;
  }
}

// A server searches the same pages again and again: their fields are made once. Sections are kept by the caller
// for as long as their file does not change, and every copy of a page shares its sections array.
const sectionFields = new WeakMap();
const pageFields = new WeakMap();

function fieldsOf(section) {
  let f = sectionFields.get(section);
  if (!f) {
    f = { heading: new Field(section.heading.join(" › ")), body: new Field(section.text) };
    sectionFields.set(section, f);
  }
  return f;
}

function fieldsOfPage(page) {
  const tags = [...page.tags, page.type].join(" ");
  let f = pageFields.get(page.sections);
  if (!f || f.title.source !== page.title || f.path.source !== page.path || f.tags.source !== tags) {
    f = { title: new Field(page.title), path: new Field(page.path), tags: new Field(tags) };
    f.title.source = page.title;
    f.path.source = page.path;
    f.tags.source = tags;
    pageFields.set(page.sections, f);
  }
  return f;
}

// ---------------------------------------------------------------- ranking

/** How much a match counts in each field. */
const WEIGHTS = { title: 4, heading: 3, tags: 2, path: 2, body: 1 };
const K1 = 1.2;
const B = 0.75;
/** At most this many sections of one page are listed, so one long page does not fill the results. */
export const PER_PAGE = 3;

const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;

/** The index n characters (code points) before i in s. */
export function charsBefore(s, i, n) {
  for (; n > 0 && i > 0; n--) i -= i >= 2 && isLow(s.charCodeAt(i - 1)) && isHigh(s.charCodeAt(i - 2)) ? 2 : 1;
  return i;
}

/** The index n characters (code points) after i in s. */
export function charsAfter(s, i, n) {
  for (; n > 0 && i < s.length; n--) i += isHigh(s.charCodeAt(i)) && isLow(s.charCodeAt(i + 1)) ? 2 : 1;
  return i;
}

const SNIPPET_BEFORE = 20;
const SNIPPET_AFTER = 60;

/** Up to 80 characters of the body around the first match of term (or its start), with … where it was cut. */
function snippet(body, term) {
  const text = body.aligned ? body.text : body.norm;
  const at = term === null ? -1 : body.find(term);
  const end = charsAfter(text, Math.max(at, 0), at < 0 ? SNIPPET_BEFORE + SNIPPET_AFTER : SNIPPET_AFTER);
  // near the end of the text, the characters not used after the match go before it
  const unused = at < 0 ? 0 : SNIPPET_AFTER - Array.from(text.slice(at, end)).length;
  let start = at < 0 ? 0 : charsBefore(text, at, SNIPPET_BEFORE + unused);
  // do not start in the middle of an English word
  if (start > 0 && /\w/.test(text[start - 1]) && /\w/.test(text[start])) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < at) start = space + 1;
  }
  return (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
}

/** Rank the sections of pages that match q, best first, at most limit of them. */
export function search(pages, q, limit = 10) {
  const kept = pages.filter((p) => keep(p, q));
  const newest = (a, b) =>
    a.page.date !== b.page.date ? (a.page.date < b.page.date ? 1 : -1) : b.page.mtime - a.page.mtime;

  // Only filters: the pages, newest first, each by its first section.
  if (!q.terms.length) {
    const hits = kept
      .filter((p) => p.sections.length)
      .map((page) => {
        const section = page.sections[0];
        return { page, section, score: 0, snippet: snippet(fieldsOf(section).body, null) };
      })
      .filter((h) => !q.not.some((t) => fieldsOf(h.section).body.find(t) >= 0))
      .sort(newest);
    return { hits: hits.slice(0, limit), sections: hits.length, pages: hits.length, capped: false };
  }

  // Count every term in every field of every section: BM25 needs, for each term, how many sections contain it.
  const df = new Array(q.terms.length).fill(0);
  let total = 0;
  let totalLength = 0;
  const matches = [];
  for (const page of kept) {
    const pf = fieldsOfPage(page);
    const pageTf = q.terms.map((t) => [pf.title.count(t), pf.path.count(t), pf.tags.count(t)]);
    const pageNot = q.not.some((t) => pf.title.find(t) >= 0 || pf.path.find(t) >= 0 || pf.tags.find(t) >= 0);
    for (const section of page.sections) {
      total += 1;
      totalLength += section.text.length;
      const { heading, body } = fieldsOf(section);
      let all = true;
      const around = [];
      const inBody = [];
      q.terms.forEach((t, i) => {
        const [title, where, tags] = pageTf[i];
        const a =
          WEIGHTS.title * title + WEIGHTS.path * where + WEIGHTS.tags * tags + WEIGHTS.heading * heading.count(t);
        const b = body.count(t);
        if (a + b > 0) df[i] += 1;
        else all = false;
        around.push(a);
        inBody.push(b);
      });
      // A heading with nothing under it but more headings: its subsections carry its heading and are listed instead.
      if (!all || pageNot || !section.text) continue;
      if (q.not.some((t) => heading.find(t) >= 0 || body.find(t) >= 0)) continue;
      matches.push({ page, section, body, heading, around, inBody });
    }
  }

  const average = totalLength / Math.max(total, 1) || 1;
  const idf = df.map((n) => Math.log(1 + (total - n + 0.5) / (n + 0.5)));
  const ranked = matches.map(({ page, section, body, heading, around, inBody }) => {
    const lengthNorm = 1 - B + (B * section.text.length) / average;
    const score = around.reduce((sum, a, i) => {
      const f = a + (WEIGHTS.body * inBody[i]) / lengthNorm;
      return sum + (idf[i] * f * (K1 + 1)) / (f + K1);
    }, 0);
    // The snippet shows the rarest term that is in the body.
    let best = null;
    inBody.forEach((n, i) => {
      if (n && (best === null || idf[i] > idf[best])) best = i;
    });
    const onlyPage = best === null && q.terms.every((t) => heading.find(t) < 0);
    return { page, section, score, snippet: snippet(body, best === null ? null : q.terms[best]), onlyPage };
  });
  ranked.sort((a, b) => b.score - a.score || newest(a, b) || a.section.start - b.section.start);

  // Sections that match only through the page (its title, tags or path) are all alike: list the first one.
  const seen = new Set();
  const listed = ranked.filter((h) => {
    if (!h.onlyPage) return true;
    if (seen.has(h.page.sections)) return false;
    seen.add(h.page.sections);
    return true;
  });
  const perPage = new Map();
  const hits = [];
  for (const { onlyPage: _, ...h } of listed) {
    const n = perPage.get(h.page.sections) ?? 0;
    perPage.set(h.page.sections, n + 1);
    if (n < PER_PAGE && hits.length < limit) hits.push(h);
  }
  const capped = [...perPage.values()].some((n) => n > PER_PAGE);
  return { hits, sections: listed.length, pages: perPage.size, capped };
}

/**
 * The part of a URL after the page that jumps to a section: #id, or for a heading without an id a text fragment
 * (#:~:text=...), which browsers scroll to. "" for the top of the page.
 */
export function anchor(section) {
  if (section.id) return `#${encodeURIComponent(section.id)}`;
  const heading = section.heading[section.heading.length - 1];
  if (!heading) return "";
  // in a text fragment, - , and & have a meaning of their own
  return `#:~:text=${encodeURIComponent(heading).replace(/-/g, "%2D").replace(/,/g, "%2C")}`;
}
