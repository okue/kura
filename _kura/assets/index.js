// The kura index. DATA (roots → folders → files) becomes a folder tree on the left and files on the right.
// Choosing a folder changes the URL to <base><root>/<dir>/ without a reload. Search and filters live in
// ?q=, ?type= and one ?tag= per selected tag.
// With words in the search box, the right side lists the matching sections instead, best first: the server ranks
// them (/_kura/api/search), or in a static build rank.js does it here, on _kura/sections.json.
// TEXT holds the UI strings (text.ts). SITE says where the site starts (base) and whether
// it was written by kura build (static). Each file carries its own href.
"use strict";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (key, values = {}) => TEXT[key].replace(/\{(\w+)\}/g, (_, k) => values[k]);
const files = (n) => fmt(n === 1 ? "files_one" : "files_many", { n });
const plural = (key, n) => fmt(n === 1 ? `${key}_one` : `${key}_many`, { n });
const foundText = (r) => fmt(r.results.length < r.sections ? "found_top" : "found", {
  shown: r.results.length, sections: plural("sections", r.sections), pages: plural("pages", r.pages),
}) + (r.capped ? ` · ${fmt("per_page", { n: r.perPage ?? 3 })}` : "");
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
const focusHref = (key) => SITE.base + (key ? enc(key) + "/" : "");
const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
// Formats the browser shows. Anything else (sqlite files, archives, ...) is downloaded.
// csv, toml and the rest of urls.TEXT_EXTS come as text/plain (a .txt copy in a static build).
const VIEWABLE = new Set(["svg", "png", "jpg", "jpeg", "gif", "webp", "pdf", "txt", "json", "log", "xml",
  "csv", "tsv", "toml", "yaml", "yml", "ini", "wav", "mp3", "m4a", "mp4"]);

// Folders as a flat list. key is "root" for files at the top of a root, "root/dir" otherwise.
const FOLDERS = DATA.roots.flatMap((r) =>
  r.folders.map((f) => ({ root: r.name, dir: f.dir, key: f.dir ? `${r.name}/${f.dir}` : r.name, pages: f.pages, others: f.others })));

const state = { focus: "", q: "", type: "", tags: [] };
const PAGE = 50; // sections asked for at a time
let found = null; // the last search: { terms, sections, pages, results } or { error }
let limit = PAGE;
let selected = 0; // the result Enter opens
let seq = 0;
let timer = null;

function readLocation() {
  let path = location.pathname;
  if (path.startsWith(SITE.base)) path = path.slice(SITE.base.length);
  path = path.replace(/(^|\/)index\.html$/, "$1");
  state.focus = path.split("/").filter(Boolean).map(decodeURIComponent).join("/");
  const p = new URLSearchParams(location.search);
  for (const k of ["q", "type"]) state[k] = p.get(k) || "";
  state.tags = [...new Set(p.getAll("tag").filter(Boolean))];
}

function urlFor(focus) {
  const p = new URLSearchParams();
  for (const k of ["q", "type"]) if (state[k]) p.set(k, state[k]);
  for (const tag of state.tags) p.append("tag", tag);
  const qs = p.toString();
  return focusHref(focus) + (qs ? `?${qs}` : "");
}

// ---------------------------------------------------------------- filtering

const searching = () => state.q.trim() !== "";
const narrowed = () => !!(state.type || state.tags.length);
const inFocus = (f) => !state.focus || f.key === state.focus || f.key.startsWith(state.focus + "/");
const rootInFocus = (r) => !state.focus || r.name === state.focus || state.focus.startsWith(r.name + "/");
const pageMatch = (p) => (!state.type || p.type === state.type) && state.tags.every((tag) => p.tags.includes(tag));
// While searching, other files (images, csv, ...) are listed when their name has every word.
const words = () => (found?.terms ?? []);
const otherMatch = (o) => searching()
  ? words().length > 0 && words().every((w) => o.name.toLowerCase().includes(w))
  : !narrowed();

/** The search box with the type, the tags and the folder chosen on the page, in the syntax of kura search. */
function query() {
  const quoted = (v) => (/[\s"]/.test(v) ? `"${v.replace(/"/g, "")}"` : v);
  const parts = [state.q.trim()];
  if (state.type) parts.push(`type:${quoted(state.type)}`);
  for (const tag of state.tags) parts.push(`tag:${quoted(tag)}`);
  if (state.focus) parts.push(`in:${quoted(state.focus)}`);
  return parts.join(" ");
}

// Mark the words of the search where the search found them: a word that starts with a letter or digit only where a
// word starts (as Field.find in rank.js), other text anywhere.
const alnum = (c) => /[a-z0-9]/i.test(c || "");
function hl(text) {
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return esc(text);
  const marks = new Array(text.length).fill(false);
  for (const t of words()) {
    for (let i = lower.indexOf(t); i >= 0 && t; i = lower.indexOf(t, i + 1)) {
      const camel = /[a-z]/.test(text[i - 1] || "") && /[A-Z]/.test(text[i]);
      if (!alnum(t[0]) || !alnum(text[i - 1]) || camel) marks.fill(true, i, i + t.length);
    }
  }
  let out = "";
  for (let i = 0; i < text.length;) {
    let j = i;
    while (j < text.length && marks[j] === marks[i]) j++;
    out += marks[i] ? `<mark>${esc(text.slice(i, j))}</mark>` : esc(text.slice(i, j));
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------- rendering

// The folders of a root as a tree. Folders without files of their own still get a node; counts include subfolders.
function folderTree(rootName) {
  const nodes = new Map();
  for (const f of FOLDERS) {
    if (f.root !== rootName || !f.dir) continue;
    const parts = f.dir.split("/");
    parts.forEach((part, i) => {
      const dir = parts.slice(0, i + 1).join("/");
      if (!nodes.has(dir)) nodes.set(dir, { key: `${rootName}/${dir}`, parts: parts.slice(0, i + 1), label: part, count: 0, hint: "" });
      nodes.get(dir).count += f.pages.length;
    });
    nodes.get(f.dir).hint = f.pages.slice(0, 3).map((p) => p.title).join("\n");
  }
  const cmp = (a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i].localeCompare(b[i]);
    return a.length - b.length;
  };
  return [...nodes.values()].sort((a, b) => cmp(a.parts, b.parts));
}

function renderSide() {
  const item = (key, label, count, cls, depth = 0, title = label) =>
    `<a class="side-item ${cls}${state.focus === key ? " active" : ""}" href="${focusHref(key)}" data-focus="${esc(key)}"` +
    ` style="--depth:${depth}" title="${esc(title)}"><span class="label">${esc(label)}</span><span class="count">${count || ""}</span></a>`;
  let out = item("", TEXT.all, FOLDERS.reduce((n, f) => n + f.pages.length, 0), "all");
  for (const r of DATA.roots) {
    if (r.missing) {
      out += item(r.name, r.name, TEXT.missing, "root missing", 0, fmt("missing_folder", { path: r.path }));
      continue;
    }
    out += item(r.name, r.name, FOLDERS.filter((f) => f.root === r.name).reduce((n, f) => n + f.pages.length, 0), "root", 0, r.path);
    for (const n of folderTree(r.name)) {
      // The tooltip shows a few titles: folder names alone (dates, UUIDs) often say little.
      out += item(n.key, n.label, n.count, "", n.parts.length, n.hint ? `${n.parts.join("/")}\n\n${n.hint}` : n.parts.join("/"));
    }
  }
  $("#side").innerHTML = out;
}

function filterButton(key, value, label, cls = "chip") {
  const active = key === "tag" ? state.tags.includes(value) : state.type === value;
  return `<button class="${cls}${active ? " active" : ""}" aria-pressed="${active}" data-${key}="${esc(value)}">${label}</button>`;
}

function renderFilters() {
  // Types and tags (from the front matter of notes) in the chosen folder.
  const pages = FOLDERS.filter(inFocus).flatMap((f) => f.pages);
  const countBy = (key) => {
    // Keep active filters removable even after navigating to a folder with no matches.
    const selected = key === "tags" ? state.tags : (state.type ? [state.type] : []);
    const m = new Map(selected.map((v) => [v, 0]));
    for (const p of pages) for (const v of [].concat(p[key] || [])) if (v) m.set(v, (m.get(v) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const row = (label, key, entries, prefix = "") => entries.length ? `
    <div class="label">${esc(label)}</div>
    <div>${entries.map(([v, c]) =>
      filterButton(key, v, `${prefix}${esc(v)} <span class="count">${c}</span>`)).join("")}</div>` : "";
  $("#filters").innerHTML =
    row(TEXT.filter_type, "type", countBy("type")) +
    row(TEXT.filter_tag, "tag", countBy("tags"), "#");
  $("#clear").hidden = !narrowed();
}

function chips(p) {
  return (p.type ? filterButton("type", p.type, hl(p.type), `badge type-${esc(p.type)}`) : "") +
    p.tags.map((t) => filterButton("tag", t, "#" + hl(t))).join("");
}

function section(f, pages, others, heading = true) {
  let prev = null;
  const rows = pages.map((p) => {
    const newday = prev !== null && prev !== p.date;
    prev = p.date;
    const stem = p.name.replace(/\.[^.]+$/, "");
    const fname = p.title !== stem && p.title !== p.name ? `<div class="fname">${hl(p.name)}</div>` : "";
    return `
      <tr class="${newday ? "newday" : ""}">
        <td class="date">${esc(p.date)}</td>
        <td><a class="title" href="${esc(p.href)}">${hl(p.title)}</a><span class="kind kind-${esc(p.kind)}">${esc(p.kind)}</span>${fname}</td>
        <td class="tags">${chips(p)}</td>
      </tr>`;
  }).join("");
  const rest = others.length ? `
    <details class="others"${searching() ? " open" : ""}>
      <summary>${esc(fmt("other_files", { n: others.length }))}</summary>
      <ul>${others.map((o) => `<li><a href="${esc(o.href)}"${VIEWABLE.has(o.ext.toLowerCase()) ? "" : " download"}>${hl(o.name)}</a><span class="size">${size(o.size)}</span></li>`).join("")}</ul>
    </details>` : "";
  const title = `${esc(f.root)}<span class="sep">/</span>${f.dir ? esc(f.dir) : esc(TEXT.top_level)}`;
  return `
    <section class="folder">
      ${heading ? `<h2><a href="${focusHref(f.key)}" data-focus="${esc(f.key)}">${title}</a><span class="count">${esc(files(pages.length))}</span></h2>` : ""}
      ${rows ? `<table class="list"><tbody>${rows}</tbody></table>` : ""}
      ${rest}
    </section>`;
}

function renderSections() {
  const out = [];
  for (const r of DATA.roots) {
    if (r.missing && rootInFocus(r)) {
      out.push(`<section class="folder"><h2>${esc(r.name)}</h2><div class="warn">${esc(fmt("missing_folder", { path: r.path }))}</div></section>`);
    }
  }
  let shown = 0, total = 0;
  const hits = [];
  for (const f of FOLDERS) {
    if (!inFocus(f)) continue;
    total += f.pages.length;
    const pages = f.pages.filter(pageMatch);
    const others = f.others.filter(otherMatch);
    shown += pages.length;
    if (pages.length || others.length) hits.push([f, pages, others]);
  }
  // A single folder that is also the chosen one needs no heading: the page heading already names it.
  const alone = hits.length === 1 && hits[0][0].key === state.focus;
  for (const [f, pages, others] of hits) out.push(section(f, pages, others, !alone));
  $("#sections").innerHTML = out.join("") || `<div class="empty">${esc(narrowed() ? TEXT.no_match : TEXT.no_files)}</div>`;
  return [shown, total];
}

// The matching sections, best first: the title and headings link to the section.
function renderResults() {
  if (!found) {
    $("#sections").innerHTML = `<div class="empty">${esc(TEXT.searching)}</div>`;
    return;
  }
  if (found.error) {
    $("#sections").innerHTML = `<div class="warn">${esc(found.error)}</div>`;
    return;
  }
  const items = found.results.map((h, i) => `
    <li class="hit${i === selected ? " selected" : ""}" data-index="${i}">
      <a class="hit-title" href="${esc(h.href)}">${hl(h.title)}${h.heading.map((x) => `<span class="sep">›</span>${hl(x)}`).join("")}</a><span class="kind kind-${esc(h.kind)}">${esc(h.kind)}</span>
      <div class="hit-meta"><span class="date">${esc(h.date)}</span><span class="path">${hl(h.path)}</span>${chips(h)}</div>
      ${h.snippet ? `<div class="snippet">${hl(h.snippet)}</div>` : ""}
    </li>`).join("");
  const more = found.sections > found.results.length && found.results.length >= limit
    ? `<button class="more" data-more="1">${esc(TEXT.show_more)}</button>` : "";
  const others = FOLDERS.filter(inFocus).flatMap((f) => f.others.filter(otherMatch).map((o) => [f, o]));
  const rest = others.length ? `
    <details class="others" open>
      <summary>${esc(fmt("other_files", { n: others.length }))}</summary>
      <ul>${others.map(([f, o]) => `<li><a href="${esc(o.href)}"${VIEWABLE.has(o.ext.toLowerCase()) ? "" : " download"}>${hl(o.name)}</a><span class="size">${esc(f.key)}</span></li>`).join("")}</ul>
    </details>` : "";
  $("#sections").innerHTML = items
    ? `<ol class="results">${items}</ol>${more}${rest}`
    : `<div class="empty">${esc(TEXT.no_sections)}</div>${rest}`;
}

function renderHead(count) {
  const parts = state.focus ? state.focus.split("/") : [];
  $("#crumb").innerHTML = parts.length
    ? parts.map((p, i) => { const key = parts.slice(0, i + 1).join("/"); return `<a href="${focusHref(key)}" data-focus="${esc(key)}">${esc(p)}</a>`; }).join('<span class="sep">/</span>')
    : esc(TEXT.all);
  $("#count").textContent = count;
  document.title = state.focus ? `${state.focus} - kura` : "kura";
}

function render() {
  renderSide();
  renderFilters();
  if (searching()) {
    renderResults();
    renderHead(found && !found.error ? foundText(found) : "");
  } else {
    const [shown, total] = renderSections();
    renderHead(shown === total ? files(total) : fmt("files_of", { shown, total }));
  }
}

// ---------------------------------------------------------------- search

// A static build has no server: it ships the sections of every page (_kura/sections.json) and ranks them here with
// the server's own code (rank.js).
let local = null;

async function searchHere(q, n) {
  local ??= Promise.all([
    import(SITE.base + "_kura/assets/rank.js"),
    fetch(SITE.base + "_kura/sections.json").then((res) => res.json()),
  ]).then(([rank, pages]) => ({
    rank,
    pages: pages.map((p) => ({ ...p, sections: p.sections.map(([level, heading, id, start, end, text]) => ({ level, heading, id, start, end, text })) })),
  }));
  const { rank, pages } = await local;
  let parsed;
  try { parsed = rank.parseQuery(q); } catch (e) { return { error: e.message }; }
  const r = rank.search(rank.isEmpty(parsed) ? [] : pages, parsed, n);
  return {
    terms: parsed.terms,
    sections: r.sections,
    pages: r.pages,
    capped: r.capped,
    perPage: rank.PER_PAGE,
    results: r.hits.map((h) => ({
      path: h.page.path, href: h.page.href + rank.anchor(h.section), title: h.page.title, heading: h.section.heading,
      kind: h.page.kind, date: h.page.date, type: h.page.type, tags: h.page.tags, snippet: h.snippet,
    })),
  };
}

async function runSearch() {
  const mine = ++seq;
  if (!searching()) { found = null; render(); return; }
  try {
    let result;
    if (SITE.static) {
      result = await searchHere(query(), limit);
    } else {
      const res = await fetch(`${SITE.base}_kura/api/search?q=${encodeURIComponent(query())}&limit=${limit}`);
      result = await res.json();
    }
    if (mine !== seq) return; // a newer search is on its way
    found = result;
    selected = Math.min(selected, Math.max(0, (found.results?.length ?? 1) - 1));
    render();
  } catch (e) { console.error(e); }
}

function select(i) {
  const items = document.querySelectorAll(".hit");
  if (!items.length) return;
  selected = (i + items.length) % items.length;
  items.forEach((el, n) => el.classList.toggle("selected", n === selected));
  items[selected].scrollIntoView({ block: "nearest" });
}

// ---------------------------------------------------------------- events

const input = $("#q");
$("#clear").textContent = TEXT.clear_filters;

/** Search again after the folder or a filter changed (the search box itself waits a moment, see input). */
function again() {
  if (!searching()) return;
  limit = PAGE;
  selected = 0;
  runSearch();
}

function go(focus) {
  state.focus = focus;
  history.pushState(null, "", urlFor(focus));
  render();
  again();
  window.scrollTo(0, 0);
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-focus]");
  if (a) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // let the browser open a new tab
    e.preventDefault();
    go(a.dataset.focus);
    return;
  }
  if (e.target.closest("[data-more]")) {
    limit += PAGE;
    runSearch();
    return;
  }
  const b = e.target.closest("[data-type],[data-tag],[data-clear]");
  if (!b) return;
  const { type, tag } = b.dataset;
  if (b.dataset.clear) {
    state.type = "";
    state.tags = [];
  } else if (tag !== undefined) {
    state.tags = state.tags.includes(tag) ? state.tags.filter((t) => t !== tag) : [...state.tags, tag];
  } else {
    state.type = state.type === type ? "" : type;
  }
  history.pushState(null, "", urlFor(state.focus));
  render();
  again();
});

window.addEventListener("popstate", () => {
  const before = query();
  readLocation();
  input.value = state.q;
  if (before !== query()) {
    clearTimeout(timer);
    again();
  }
  render();
});

input.addEventListener("input", () => {
  const was = searching();
  state.q = input.value;
  history.replaceState(null, "", urlFor(state.focus));
  if (!searching()) found = null;
  else if (!was) found = null; // a new search: no old results meanwhile
  limit = PAGE;
  selected = 0;
  render();
  clearTimeout(timer);
  timer = setTimeout(runSearch, 180);
});

document.addEventListener("keydown", (e) => {
  const el = document.activeElement;
  const typing = el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); input.focus(); input.select(); return; }
  if (e.key === "/" && !typing) { e.preventDefault(); input.focus(); input.select(); return; }
  if (e.key === "Escape" && el === input) { input.value = ""; input.dispatchEvent(new Event("input")); return; }
  // ↑ ↓ choose a result and Enter opens it, from the search box or from the page (not while an IME is composing)
  if (!searching() || !found?.results?.length || e.isComposing || (typing && el !== input)) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    select(selected + (e.key === "ArrowDown" ? 1 : -1));
  } else if (e.key === "Enter" && el === input) {
    e.preventDefault();
    const href = found.results[selected]?.href;
    if (href && (e.metaKey || e.ctrlKey)) window.open(href, "_blank");
    else if (href) location.href = href;
  }
});

readLocation();
input.value = state.q;
render();
if (searching()) runSearch();
if (location.hash === "#search") { // came from ⌘K on a note page
  history.replaceState(null, "", location.pathname + location.search);
  input.focus();
  input.select();
}
