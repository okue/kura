// markdown-it plugins shared by .md notes and .mdk reports.
//
// kura was first written in Python with markdown-it-py and mdit-py-plugins. These plugins produce the same tokens and
// HTML as those did, so pages and reports look the same as before: front matter, Obsidian callouts, task lists,
// [text]{.class} spans and heading ids.

import type MarkdownIt from "markdown-it";
import type { StateBlock, StateCore, StateInline, Token } from "markdown-it";
import { strip } from "./util.ts";

// ---------------------------------------------------------------- front matter

/** `---` YAML `---` at the very top becomes a hidden front_matter token (its text in content). */
export function frontMatterPlugin(md: MarkdownIt): void {
  md.block.ruler.before("table", "front_matter", frontMatterRule, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
}

function isCodeBlock(state: StateBlock, line: number): boolean {
  return state.sCount[line] - state.blkIndent >= 4;
}

function frontMatterRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const marker = "-";
  let start = state.bMarks[startLine] + state.tShift[startLine];
  let max = state.eMarks[startLine];
  if (startLine !== 0 || state.src[0] !== marker) return false;
  let pos = start + 1;
  while (pos <= max && pos < state.src.length) {
    if (state.src[pos] !== marker) break;
    pos++;
  }
  const markerCount = pos - start;
  if (markerCount < 3) return false;
  if (silent) return true;

  let nextLine = startLine;
  let autoClosed = false;
  for (;;) {
    nextLine++;
    if (nextLine >= endLine) return false; // not closed
    start = state.bMarks[nextLine] + state.tShift[nextLine];
    max = state.eMarks[nextLine];
    if (state.sCount[nextLine] === 0 && state.src.startsWith("...", start) && state.skipSpaces(start + 3) >= max) {
      autoClosed = true; // YAML document-end marker
      break;
    }
    if (start < max && state.sCount[nextLine] < state.blkIndent) break;
    if (state.src[start] !== marker) continue;
    if (isCodeBlock(state, nextLine)) continue;
    pos = start + 1;
    while (pos < max) {
      if (state.src[pos] !== marker) break;
      pos++;
    }
    if (pos - start < markerCount) continue;
    pos = state.skipSpaces(pos);
    if (pos < max) continue;
    autoClosed = true;
    break;
  }

  const oldParent = state.parentType;
  const oldLineMax = state.lineMax;
  state.parentType = "container" as typeof state.parentType;
  state.lineMax = nextLine;
  const token = state.push("front_matter", "", 0);
  token.hidden = true;
  token.markup = "---";
  token.content = state.src.slice(state.bMarks[startLine + 1], state.eMarks[nextLine - 1]);
  token.block = true;
  state.parentType = oldParent;
  state.lineMax = oldLineMax;
  state.line = nextLine + (autoClosed ? 1 : 0);
  token.map = [startLine, state.line];
  return true;
}

// ---------------------------------------------------------------- lines of table cells

/** Give the text of each table cell the line of its row, as markdown-it-py does, so problems there have a line. */
export function tableCellLinesPlugin(md: MarkdownIt): void {
  md.core.ruler.after("block", "table_cell_lines", (state) => {
    let row: [number, number] | null = null;
    for (const tok of state.tokens) {
      if (tok.type === "tr_open") row = tok.map;
      else if (tok.type === "tr_close") row = null;
      else if (row && tok.type === "inline" && !tok.map) tok.map = [row[0], row[1]];
    }
  });
}

// ---------------------------------------------------------------- callouts

/** Callout types → color class. The type names are Obsidian's, so notes can be pasted as they are. */
export const CALLOUT_GROUPS: Record<string, string[]> = {
  info: ["note", "info", "abstract", "summary", "tldr", "todo", "example", "quote", "cite"],
  ok: ["tip", "hint", "important", "success", "check", "done"],
  ask: ["question", "help", "faq"],
  warn: ["warning", "caution", "attention"],
  bad: ["danger", "error", "failure", "fail", "missing", "bug"],
};
export const CALLOUT_GROUP_OF: Record<string, string> = Object.fromEntries(
  Object.entries(CALLOUT_GROUPS).flatMap(([group, kinds]) => kinds.map((kind) => [kind, group])),
);
const CALLOUT_HEAD = /^\[!([A-Za-z-]+)\]([+-]?)[ \t]*(.*)$/;

/** Turn `> [!type] Title` blockquotes into callouts, as Obsidian does. Types are checked after parsing. */
export function calloutRule(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== "blockquote_open" || tokens[i + 1]?.type !== "paragraph_open") continue;
    const content = tokens[i + 2].content;
    const nl = content.indexOf("\n");
    const first = nl < 0 ? content : content.slice(0, nl);
    const rest = nl < 0 ? "" : content.slice(nl + 1);
    const m = CALLOUT_HEAD.exec(first);
    if (!m) continue;
    const kind = m[1].toLowerCase();
    const fold = m[2];
    let title = strip(m[3]);
    const close = tokens.findIndex((t, k) => k > i && t.type === "blockquote_close" && t.level === tok.level);
    const tag = fold ? "details" : "div";
    tok.type = "callout_open";
    tok.tag = tag;
    tok.meta = { kind };
    tokens[close].type = "callout_close";
    tokens[close].tag = tag;
    tok.attrs = [["class", `callout ${CALLOUT_GROUP_OF[kind] ?? "info"}`]];
    if (fold === "+") tok.attrs.push(["open", ""]);
    if (strip(rest)) tokens[i + 2].content = rest;
    else tokens.splice(i + 1, 3);
    title = title || (fold ? "Details" : "");
    if (title) {
      const titleTag = fold ? "summary" : "div";
      const open = new state.Token("callout_title_open", titleTag, 1);
      open.attrs = [["class", "callout-title"]];
      open.block = true;
      const inline = new state.Token("inline", "", 0);
      inline.content = title;
      inline.children = [];
      const end = new state.Token("callout_title_close", titleTag, -1);
      end.block = true;
      tokens.splice(i + 1, 0, open, inline, end);
    }
  }
}

// ---------------------------------------------------------------- task lists

/**
 * `- [ ] item` and `- [x] item` as GitHub renders them, in .mdk reports. This is markdown-it-py's own task list
 * support: the checkbox is an <input> after <li>, and the list gets the class contains-task-list.
 */
export function taskListPlugin(md: MarkdownIt): void {
  md.core.ruler.after("block", "task_lists", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length - 2; i++) {
      const item = tokens[i];
      if (item.type !== "list_item_open" || tokens[i + 1].type !== "paragraph_open") continue;
      const inline = tokens[i + 2];
      const m = /^\[([ xX])\][ \t]/.exec(inline.content);
      if (!m || tokens[i + 1].map?.[0] !== item.map?.[0]) continue;
      item.meta = { ...(item.meta ?? {}), checked: m[1] !== " " };
      inline.content = inline.content.slice(4).replace(/^[\t\n\v\f\r ]+/, "");
      item.attrJoin("class", "task-list-item");
      const list = parentOf(tokens, i);
      if (list >= 0 && !tokens[list].attrGet("class")?.split(" ").includes("contains-task-list")) {
        tokens[list].attrJoin("class", "contains-task-list");
      }
    }
  });
  const itemOpen = md.renderer.rules.list_item_open;
  md.renderer.rules.list_item_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    let out = itemOpen ? itemOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
    if (token.meta && "checked" in token.meta) {
      out += `<input class="task-list-item-checkbox" disabled="" type="checkbox"${token.meta.checked ? ' checked=""' : ""}> `;
    }
    return out;
  };
}

function parentOf(tokens: Token[], index: number): number {
  const level = tokens[index].level - 1;
  for (let i = index - 1; i >= 0; i--) if (tokens[i].level === level) return i;
  return -1;
}

/**
 * Task lists in .md notes, as mdit-py-plugins (and markdown-it-task-lists) render them: the checkbox goes into the
 * paragraph, disabled="disabled".
 */
export function noteTaskListPlugin(md: MarkdownIt): void {
  md.core.ruler.after("inline", "github-tasklists", (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length - 1; i++) {
      const tok = tokens[i];
      if (
        tok.type !== "inline" ||
        tokens[i - 1].type !== "paragraph_open" ||
        tokens[i - 2].type !== "list_item_open" ||
        !/^\[[ xX]][ \t\n\v\f\r]+/.test(tok.content)
      ) {
        continue;
      }
      const checkbox = new state.Token("html_inline", "", 0);
      if (tok.content.startsWith("[ ] ")) {
        checkbox.content = '<input class="task-list-item-checkbox" disabled="disabled" type="checkbox">';
      } else if (tok.content.startsWith("[x] ") || tok.content.startsWith("[X] ")) {
        checkbox.content =
          '<input class="task-list-item-checkbox" checked="checked" disabled="disabled" type="checkbox">';
      }
      const children = tok.children ?? [];
      children.unshift(checkbox);
      children[1].content = children[1].content.slice(3);
      tok.content = tok.content.slice(3);
      tokens[i - 2].attrSet("class", "task-list-item");
      const parent = parentOf(tokens, i - 2);
      if (parent >= 0) tokens[parent].attrSet("class", "contains-task-list");
    }
  });
}

// ---------------------------------------------------------------- [text]{.class} spans

const SPACE = /\s/;
const SPACE_PUNCT = /[\s!"#$%&'()*+,./;<=>?@[\]^`{|}~]/;
const KEY_CHAR = /[a-zA-Z\d_:-]/;

/** Read {#id .class key=value} at the start of s. Returns [index of the closing }, attributes], or null. */
export function parseAttrs(s: string): [number, Record<string, string>] | null {
  type Kind = "id" | "class" | "key" | "value";
  const found: [number, number, Kind][] = [];
  let state = "start";
  let start = 0;
  const lastPercent = s.lastIndexOf("%");
  for (let pos = 0; pos < s.length; pos++) {
    const c = s[pos];
    if (state === "comment" && c === "}" && pos > lastPercent) state = "done";
    else if (state === "start") {
      if (c !== "{") return null;
      state = "scan";
    } else if (state === "scan") {
      if (c === " " || c === "\t" || c === "\n" || c === "\r") state = "scan";
      else if (c === "}") state = "done";
      else if (c === "#" || c === "%" || c === ".") {
        start = pos;
        state = c === "#" ? "id" : c === "%" ? "comment" : "class";
      } else if (KEY_CHAR.test(c)) {
        start = pos;
        state = "key";
      } else return null;
    } else if (state === "comment") {
      if (c === "%") state = "scan";
    } else if (state === "id" || state === "class") {
      if (!SPACE_PUNCT.test(c)) continue;
      if (c === "}" || SPACE.test(c)) {
        if (pos - 1 > start) found.push([start + 1, pos, state]);
        state = c === "}" ? "done" : "scan";
      } else return null;
    } else if (state === "key") {
      if (c === "=") {
        found.push([start, pos, "key"]);
        state = "value";
      } else if (!KEY_CHAR.test(c)) return null;
    } else if (state === "value") {
      if (c === '"') {
        start = pos;
        state = "quoted";
      } else if (KEY_CHAR.test(c)) {
        start = pos;
        state = "bare";
      } else return null;
    } else if (state === "bare") {
      if (KEY_CHAR.test(c)) continue;
      if (c === "}" || SPACE.test(c)) {
        found.push([start, pos, "value"]);
        state = c === "}" ? "done" : "scan";
      } else return null;
    } else if (state === "quoted") {
      if (c === '"') {
        found.push([start + 1, pos, "value"]);
        state = "scan";
      } else if (c === "\\") state = "escaped";
      else if (c === "{" || c === "}") return null;
      else if (c === "\n") found.push([start + 1, pos, "value"]);
    } else if (state === "escaped") {
      state = "quoted";
    }
    if (state === "done") return [pos, compileAttrs(s, found)];
  }
  return null;
}

function compileAttrs(s: string, found: [number, number, string][]): Record<string, string> {
  const attrs: Record<string, string> = {};
  const classes: string[] = [];
  for (let i = 0; i < found.length; i++) {
    const [start, end, kind] = found[i];
    if (kind === "id") attrs.id = s.slice(start, end);
    else if (kind === "class") classes.push(s.slice(start, end));
    else if (kind === "key" && i + 1 < found.length && found[i + 1][2] === "value") {
      const key = s.slice(start, end);
      const value = s.slice(found[i + 1][0], found[i + 1][1]);
      if (key === "class") classes.push(value);
      else attrs[key] = value;
      i++;
    }
  }
  if (classes.length) attrs.class = classes.join(" ");
  return attrs;
}

const URL_ATTRS = new Set(["href", "src", "action", "formaction", "xlink:href"]);

/** Put attrs on token. Event handlers (on...) and URLs that validateLink refuses are left out. */
function addAttrs(md: MarkdownIt, token: Token, attrs: Record<string, string>): void {
  for (const [key, value] of Object.entries(attrs)) {
    if (key.toLowerCase().startsWith("on")) continue;
    if (URL_ATTRS.has(key.toLowerCase())) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: browsers ignore these around a URL
      const url = value.replace(/[\t\n\r]/g, "").replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
      if (!md.validateLink(md.normalizeLink(url))) continue;
    }
    token.attrSet(key, value);
  }
}

/** `[text]{.class}` (a span) and `{.class}` right after one (more attributes for it). */
export function spanPlugin(md: MarkdownIt): void {
  md.inline.ruler.after("link", "span", (state: StateInline, silent: boolean) => {
    if (state.src[state.pos] !== "[") return false;
    const max = state.posMax;
    const labelStart = state.pos + 1;
    const labelEnd = state.md.helpers.parseLinkLabel(state, state.pos, false);
    if (labelEnd < 0) return false;
    let pos = labelEnd + 1;
    if (pos >= max) return false;
    const parsed = parseAttrs(state.src.slice(pos));
    if (!parsed) return false;
    pos += parsed[0] + 1;
    if (!silent) {
      state.pos = labelStart;
      state.posMax = labelEnd;
      const open = state.push("span_open", "span", 1);
      addAttrs(state.md, open, parsed[1]);
      state.md.inline.tokenize(state);
      state.push("span_close", "span", -1);
    }
    state.pos = pos;
    state.posMax = max;
    return true;
  });
  md.inline.ruler.push("attr", (state: StateInline, silent: boolean) => {
    if (state.pending || !state.tokens.length) return false;
    const last = state.tokens[state.tokens.length - 1];
    if (last.type !== "span_close") return false;
    const parsed = parseAttrs(state.src.slice(state.pos));
    if (!parsed) return false;
    let index = state.tokens.length - 1;
    let level = 0;
    for (; index >= 0; index--) {
      level += state.tokens[index].nesting;
      if (level === 0) break;
    }
    if (index < 0) return false;
    state.pos += parsed[0] + 1;
    if (!silent) {
      const target = state.tokens[index];
      const attrs = parsed[1];
      const cls = target.attrGet("class");
      if ("class" in attrs && cls !== null) attrs.class = `${cls} ${attrs.class}`;
      addAttrs(state.md, target, attrs);
    }
    return true;
  });
}

// ---------------------------------------------------------------- heading ids in notes

/** A heading of a page: level (1-6), text, id in the page, and the line it starts on (from 0). */
export interface HeadingInfo {
  level: number;
  text: string;
  id: string;
  line: number;
}

/** Give h1 to h4 ids made by slug, numbered when two headings give the same one. */
export function anchorsPlugin(md: MarkdownIt, slug: (title: string) => string): void {
  md.core.ruler.push("anchor", (state) => {
    const used = new Set<string>();
    for (const tok of state.tokens) {
      const id = tok.type === "heading_open" ? tok.attrGet("id") : null;
      if (id) used.add(id);
    }
    state.tokens.forEach((tok, idx) => {
      if (tok.type !== "heading_open" || !["h1", "h2", "h3", "h4"].includes(tok.tag)) return;
      if (tok.attrGet("id")) return;
      const title = (state.tokens[idx + 1].children ?? [])
        .filter((c) => c.type === "text" || c.type === "code_inline")
        .map((c) => c.content)
        .join("");
      const base = slug(title);
      let id = base;
      for (let i = 1; used.has(id); i++) id = `${base}-${i}`;
      used.add(id);
      tok.attrSet("id", id);
    });
  });
}
