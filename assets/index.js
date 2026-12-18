// The kura index. DATA (roots → folders → files) becomes a folder tree on the left and files on the right.
// Choosing a folder changes the URL to <base><root>/<dir>/ without a reload. Search and filters live in
// ?q=, ?type= and one ?tag= per selected tag.
// TEXT holds the UI strings (text.py). SITE says where the site starts (base) and whether
// it was written by kura build (static): then full-text search runs here. Each file carries its own href.
"use strict";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (key, values = {}) => TEXT[key].replace(/\{(\w+)\}/g, (_, k) => values[k]);
const files = (n) => fmt(n === 1 ? "files_one" : "files_many", { n });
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
let bodyHits = new Map(); // file → text around the match, from the full-text search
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

const terms = () => state.q.toLowerCase().split(/\s+/).filter(Boolean);
const metaMatch = (parts) => { const h = parts.join(" ").toLowerCase(); return terms().every((t) => h.includes(t)); };
const narrowed = () => !!(state.type || state.tags.length);
const filtering = () => terms().length > 0 || narrowed();
const inFocus = (f) => !state.focus || f.key === state.focus || f.key.startsWith(state.focus + "/");
const rootInFocus = (r) => !state.focus || r.name === state.focus || state.focus.startsWith(r.name + "/");
const pageMatch = (p, f) =>
  (!state.type || p.type === state.type) &&
  state.tags.every((tag) => p.tags.includes(tag)) &&
  (!terms().length || metaMatch([p.title, p.name, p.type, f.key, ...p.tags]) || bodyHits.has(p.path));
const otherMatch = (o, f) => !narrowed() && (!terms().length || metaMatch([o.name, f.key]));

function hl(text) {
  let s = esc(text);
  for (const t of terms()) {
    const re = new RegExp(esc(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    s = s.replace(re, (m) => `<mark>${m}</mark>`);
  }
  return s;
}
const snippet = (path) => (terms().length && bodyHits.get(path) ? `<div class="snippet">${hl(bodyHits.get(path))}</div>` : "");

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
        <td><a class="title" href="${esc(p.href)}">${hl(p.title)}</a><span class="kind kind-${esc(p.kind)}">${esc(p.kind)}</span>${fname}${snippet(p.path)}</td>
        <td class="tags">${chips(p)}</td>
      </tr>`;
  }).join("");
  const rest = others.length ? `
    <details class="others"${terms().length ? " open" : ""}>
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
    const pages = f.pages.filter((p) => pageMatch(p, f));
    const others = f.others.filter((o) => otherMatch(o, f));
    shown += pages.length;
    if (pages.length || others.length) hits.push([f, pages, others]);
  }
  // A single folder that is also the chosen one needs no heading: the page heading already names it.
  const alone = hits.length === 1 && hits[0][0].key === state.focus;
  for (const [f, pages, others] of hits) out.push(section(f, pages, others, !alone));
  $("#sections").innerHTML = out.join("") || `<div class="empty">${esc(filtering() ? TEXT.no_match : TEXT.no_files)}</div>`;
  return [shown, total];
}

function renderHead(shown, total) {
  const parts = state.focus ? state.focus.split("/") : [];
  $("#crumb").innerHTML = parts.length
    ? parts.map((p, i) => { const key = parts.slice(0, i + 1).join("/"); return `<a href="${focusHref(key)}" data-focus="${esc(key)}">${esc(p)}</a>`; }).join('<span class="sep">/</span>')
    : esc(TEXT.all);
  $("#count").textContent = shown === total ? files(total) : fmt("files_of", { shown, total });
  document.title = state.focus ? `${state.focus} - kura` : "kura";
}

function render() {
  renderSide();
  renderFilters();
  const [shown, total] = renderSections();
  renderHead(shown, total);
}

// ---------------------------------------------------------------- full-text search

// kura serve searches on the server (index.search). A static build has no server: it ships the text of every
// page (_kura/search.json), and the same search runs here. Keep the two alike.
let corpus = null;

function searchCorpus(docs, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const results = [];
  for (const d of docs) {
    const low = d.low;
    if (!words.every((w) => low.includes(w))) continue;
    const i = low.indexOf(words[0]);
    const start = Math.max(0, i - 40);
    results.push({ path: d.path, snippet: (start ? "…" : "") + d.text.slice(start, i + 100) + (i + 100 < d.text.length ? "…" : "") });
  }
  return results;
}

async function fetchBody() {
  const q = state.q.trim();
  const mine = ++seq;
  if (!q) { bodyHits = new Map(); render(); return; }
  try {
    let results;
    if (SITE.static) {
      corpus ??= fetch(SITE.base + "_kura/search.json")
        .then((res) => res.json())
        .then((docs) => docs.map((d) => ({ ...d, low: d.text.toLowerCase() })));
      results = searchCorpus(await corpus, q);
    } else {
      const res = await fetch(SITE.base + "_kura/api/search?q=" + encodeURIComponent(q));
      results = (await res.json()).results;
    }
    if (mine !== seq) return; // a newer search is on its way
    bodyHits = new Map(results.map((r) => [r.path, r.snippet]));
    render();
  } catch (e) { console.error(e); }
}

// ---------------------------------------------------------------- events

const input = $("#q");
$("#clear").textContent = TEXT.clear_filters;

function go(focus) {
  state.focus = focus;
  history.pushState(null, "", urlFor(focus));
  render();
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
});

window.addEventListener("popstate", () => {
  const previousQuery = state.q;
  readLocation();
  input.value = state.q;
  if (previousQuery !== state.q) {
    clearTimeout(timer);
    bodyHits.clear();
    fetchBody();
  }
  render();
});

input.addEventListener("input", () => {
  state.q = input.value;
  history.replaceState(null, "", urlFor(state.focus));
  render();
  clearTimeout(timer);
  timer = setTimeout(fetchBody, 180);
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); input.focus(); input.select(); }
  if (e.key === "Escape" && document.activeElement === input) { input.value = ""; input.dispatchEvent(new Event("input")); }
});

readLocation();
input.value = state.q;
render();
if (state.q) fetchBody();
if (location.hash === "#search") { // came from ⌘K on a note page
  history.replaceState(null, "", location.pathname + location.search);
  input.focus();
  input.select();
}
