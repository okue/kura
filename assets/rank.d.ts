// Types of rank.js, for the TypeScript that imports it. Keep in step with rank.js.

export interface RankSection {
  level: number;
  heading: string[];
  id: string;
  start: number;
  end: number;
  text: string;
}

/** A page to search: what rank.js reads of it. Callers may add their own fields; hits hand the page back. */
export interface RankPage {
  /** root/path, for in: and for matching words in the path. */
  path: string;
  title: string;
  date: string;
  mtime: number;
  type: string;
  tags: string[];
  /** Shared by every copy of the page: fields made from them are kept (see fieldsOf in rank.js). */
  sections: RankSection[];
}

export interface Query {
  terms: string[];
  not: string[];
  tags: string[];
  notTags: string[];
  types: string[];
  notTypes: string[];
  within: string[];
  notWithin: string[];
  after: string;
  before: string;
}

export interface Hit<P extends RankPage> {
  page: P;
  section: RankSection;
  score: number;
  snippet: string;
}

export interface Result<P extends RankPage> {
  hits: Hit<P>[];
  sections: number;
  pages: number;
  capped: boolean;
}

export const PER_PAGE: number;
export class QueryError extends Error {}
export function normalize(s: string): string;
export function parseQuery(q: string): Query;
export function isEmpty(q: Query): boolean;
export function search<P extends RankPage>(pages: P[], q: Query, limit?: number): Result<P>;
export function anchor(section: RankSection): string;
export function charsBefore(s: string, i: number, n: number): number;
export function charsAfter(s: string, i: number, n: number): number;
export class Field {
  constructor(text: string);
  readonly text: string;
  readonly norm: string;
  readonly aligned: boolean;
  find(term: string, from?: number): number;
  count(term: string, max?: number): number;
}
