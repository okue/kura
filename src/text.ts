// kura's own UI text. The index page gets the whole table too (index.js reads it as TEXT).

export const TEXT: Record<string, string> = {
  // index page (the whole table is also handed to index.js)
  search_placeholder: 'Search sections — words, "a phrase", -not, tag:x, type:x, after:2026-12 (/ or ⌘K)',
  all: "All",
  missing: "not found",
  missing_folder: "Folder not found: {path} — check the roots in your config.",
  filter_type: "Type",
  filter_tag: "Tag",
  clear_filters: "Clear filters",
  top_level: "(top level)",
  files_one: "{n} file",
  files_many: "{n} files",
  files_of: "{shown} of {total} files",
  other_files: "Other files ({n})",
  no_match: "No matching files",
  no_files: "No files",
  // search results
  searching: "Searching…",
  no_sections: "No matching sections",
  show_more: "Show more",
  sections_one: "1 section",
  sections_many: "{n} sections",
  pages_one: "1 page",
  pages_many: "{n} pages",
  found: "{sections} in {pages}",
  found_top: "Top {shown} of {sections} in {pages}",
  per_page: "{n} at most from one page",
  // .md pages
  search_link: "Search ⌘K",
  source: "Source",
  toc: "Contents",
  backlinks: "Linked from",
  sources: "Sources ({n})",
  created: "Created",
  updated: "Updated",
  note_missing: "Note not found",
  // .mdk pages
  mdk_errors_one: "This report breaks 1 rule.",
  mdk_errors_many: "This report breaks {n} rules.",
  mdk_errors_hint: "The page is shown anyway, but `kura export` will not write it until they are fixed.",
  line: "line {n}",
};

/** The text for key, with {name} replaced by values. */
export function t(key: string, values: Record<string, string | number> = {}): string {
  return TEXT[key].replace(/\{(\w+)\}/g, (m, name: string) => (name in values ? String(values[name]) : m));
}
