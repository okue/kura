// Types for the one dependency that ships none of its own (the @types package targets an older markdown-it).

declare module "markdown-it-footnote" {
  import type MarkdownIt from "markdown-it";

  const footnote: (md: MarkdownIt) => void;
  export default footnote;
}
