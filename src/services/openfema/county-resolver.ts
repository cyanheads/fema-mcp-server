/**
 * @fileoverview Whole-name, state-scoped lookup and deterministic close-match suggestions for
 * NFIP's exact countyCode filter.
 * @module services/openfema/county-resolver
 */

import { COUNTY_CODES } from './name-vocabulary.js';

export interface County {
  code: string;
  name: string;
}

interface StateCountyEntry {
  readonly bases: readonly string[];
  readonly county: County;
  readonly full: string;
}

const COMBINING_MARK = /\p{M}/gu;
const NON_ASCII = /[^\x20-\x7e]/;
const STRIP_PUNCTUATION = /[\s.'’\-–—‑−]/g;
const MAX_SUGGESTIONS = 5;

const isDash = (code: number): boolean =>
  code === 0x2d || code === 0x2011 || code === 0x2013 || code === 0x2014 || code === 0x2212;

const isSpace = (code: number): boolean =>
  code === 0x20 ||
  (code >= 0x09 && code <= 0x0d) ||
  (code >= 0xa0 && /\s/.test(String.fromCharCode(code)));

const isSeparator = (code: number): boolean => isSpace(code) || isDash(code);

/**
 * Non-`city` county-level type suffixes stripped before close-match comparison.
 * `city` is intentionally excluded so subcounty cities like `Jefferson City` (MO) never match
 * an unrelated county (`Jefferson County`).
 */
const NON_CITY_TYPE_WORDS: readonly (readonly string[])[] = [
  ['city', 'and', 'borough'],
  ['county', 'equivalent'],
  ['census', 'area'],
  ['municipality'],
  ['municipio'],
  ['borough'],
  ['parish'],
  ['county'],
  ['district'],
];

/** Remove existing combining runs before NFD decomposition to avoid quadratic canonical reordering. */
function foldText(name: string): string {
  if (!NON_ASCII.test(name)) return name.toLowerCase();
  return name
    .replace(COMBINING_MARK, '')
    .normalize('NFD')
    .replace(COMBINING_MARK, '')
    .toLowerCase();
}

function normalizeFolded(folded: string): string {
  return folded
    .trimStart()
    .replace(/^sainte(?:\.|\b)/, 'ste')
    .replace(/^saint(?:\.|\b)/, 'st')
    .replace(STRIP_PUNCTUATION, '');
}

function normalizeName(name: string): string {
  return normalizeFolded(foldText(name));
}

function key(state: string, name: string): string {
  return `${state}:${normalizeName(name)}`;
}

/**
 * Strip a trailing non-`city` county-level type (plain or parenthesized) from already-folded text
 * in a linear backwards scan, avoiding unanchored whitespace regex backtracking.
 */
function stripNonCityType(folded: string): string {
  let s = folded.trimEnd();
  if (s.endsWith(')')) s = s.slice(0, -1).trimEnd();
  for (const words of NON_CITY_TYPE_WORDS) {
    let pos = s.length;
    let matched = true;
    for (let w = words.length - 1; w >= 0; w--) {
      const word = words[w] as string;
      if (pos < word.length || s.slice(pos - word.length, pos) !== word) {
        matched = false;
        break;
      }
      pos -= word.length;
      if (w > 0) {
        const sepEnd = pos;
        while (pos > 0 && isSeparator(s.charCodeAt(pos - 1))) pos--;
        if (pos === sepEnd) {
          matched = false;
          break;
        }
      }
    }
    if (!matched) continue;
    let before = pos;
    while (before > 0 && isSpace(s.charCodeAt(before - 1))) before--;
    const hadOpen = before > 0 && s.charCodeAt(before - 1) === 0x28; // '('
    if (hadOpen) {
      before--;
      while (before > 0 && isSpace(s.charCodeAt(before - 1))) before--;
    }
    if (before > 0 && (hadOpen || before < pos)) return s.slice(0, before);
  }
  return folded;
}

/** Bounded Levenshtein distance; short-circuits whenever the edit distance must exceed `maxDist`. */
function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = i;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        (prev[j] as number) + 1,
        (curr[j - 1] as number) + 1,
        (prev[j - 1] as number) + cost,
      );
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[n] as number;
}

function compareCounties(a: County, b: County): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  return 0;
}

function dedupAndCap(matches: readonly County[]): County[] {
  const byCode = new Map<string, County>();
  for (const c of matches) {
    if (!byCode.has(c.code)) byCode.set(c.code, c);
  }
  return [...byCode.values()].sort(compareCounties).slice(0, MAX_SUGGESTIONS);
}

const counties = new Map<string, County[]>();
const stateEntries = new Map<string, StateCountyEntry[]>();

for (const [state, code, name, type] of COUNTY_CODES) {
  const county: County = { code, name: `${name} ${type}` };
  const aliases = [name, county.name, `${name} (${type})`];
  const bases = [normalizeName(name)];
  if (type === 'City and Borough')
    aliases.push(`${name} Borough`, `${name} (Borough)`, `${name} City and (Borough)`);
  if (state === 'VI' && name.endsWith(' Island')) {
    const short = name.slice(0, -' Island'.length);
    aliases.push(short, `${short} ${type}`, `${short} (${type})`);
    bases.push(normalizeName(short));
  }
  for (const alias of aliases) {
    const id = key(state, alias);
    const matches = counties.get(id);
    if (!matches) counties.set(id, [county]);
    else if (!matches.some((match) => match.code === code)) matches.push(county);
  }
  const entry: StateCountyEntry = { county, bases, full: normalizeName(county.name) };
  const list = stateEntries.get(state);
  if (list) list.push(entry);
  else stateEntries.set(state, [entry]);
}

/** Return every distinct declaration code for the name in a validated, upper-case state. */
export function resolveCounty(state: string, name: string): readonly County[] {
  return counties.get(key(state, name)) ?? [];
}

/**
 * Return up to 5 deterministic state-scoped close matches for an unresolved county input:
 * Tier 1 exact normalized base (after stripping non-`city` county-level types) ->
 * Tier 2 base or full-name prefix (length >= 4) ->
 * Tier 3 bounded Levenshtein distance on normalized base (<= 1 for len 4-6, <= 2 for len >= 7).
 */
export function suggestCounties(state: string, name: string): readonly County[] {
  const entries = stateEntries.get(state);
  if (!entries) return [];
  const queryBase = normalizeFolded(stripNonCityType(foldText(name)));
  if (!queryBase) return [];

  // Tier 1: exact normalized base (e.g., wrong county-level type like Harris Parish).
  const tier1 = entries.filter((e) => e.bases.includes(queryBase)).map((e) => e.county);
  if (tier1.length > 0) return dedupAndCap(tier1);

  if (queryBase.length < 4) return [];

  // Tier 2: prefix of normalized base or full name (e.g., Harri, Juneau City, Prince George).
  const tier2 = entries
    .filter((e) => e.bases.some((b) => b.startsWith(queryBase)) || e.full.startsWith(queryBase))
    .map((e) => e.county);
  if (tier2.length > 0) return dedupAndCap(tier2);

  // Tier 3: tight edit distance on normalized base (e.g., St Tamany Parish, Harrs County, St Genevieve).
  const maxDist = queryBase.length <= 6 ? 1 : 2;
  const bestByCode = new Map<string, { county: County; dist: number }>();
  for (const entry of entries) {
    let best = maxDist + 1;
    for (const base of entry.bases) {
      const dist = boundedLevenshtein(queryBase, base, maxDist);
      if (dist < best) best = dist;
    }
    if (best <= maxDist) {
      const existing = bestByCode.get(entry.county.code);
      if (!existing || best < existing.dist) {
        bestByCode.set(entry.county.code, { county: entry.county, dist: best });
      }
    }
  }
  return [...bestByCode.values()]
    .sort((a, b) => a.dist - b.dist || compareCounties(a.county, b.county))
    .slice(0, MAX_SUGGESTIONS)
    .map((item) => item.county);
}
