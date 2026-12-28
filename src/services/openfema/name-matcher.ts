/**
 * @fileoverview Case-, accent-, and dash-insensitive name matching for OpenFEMA's literal
 * `substringof` — plus county-only period, apostrophe, and word-initial `Saint`/`Sainte` ↔
 * `St.`/`Ste.` folding. OpenFEMA has no folding filter function, so a caller's name is resolved
 * to the exact-case substrings that occur in the stored values (a bundled snapshot), plus fixed
 * lower/UPPER/Title variants for values stored after the snapshot was read. Sending each as
 * an `or`-joined `substringof` keeps substring semantics with no extra request.
 * @module services/openfema/name-matcher
 */

import { DESIGNATED_AREAS, INCIDENT_TYPES, PA_COUNTIES } from './name-vocabulary.js';
import { escapeODataString } from './openfema-service.js';

const COMBINING_MARK = /\p{M}/gu;
const NON_ASCII = /[^\x20-\x7e]/;

const isDash = (code: number): boolean =>
  code === 0x2d || // - HYPHEN-MINUS
  code === 0x2011 || // ‑ NON-BREAKING HYPHEN
  code === 0x2013 || // – EN DASH
  code === 0x2014 || // — EM DASH
  code === 0x2212; // − MINUS SIGN

const isSpace = (code: number): boolean =>
  code === 0x20 ||
  (code >= 0x09 && code <= 0x0d) ||
  (code >= 0xa0 && /\s/.test(String.fromCharCode(code)));

const isCountyPunctuation = (code: number): boolean =>
  code === 0x2e || // . FULL STOP
  code === 0x27 || // ' APOSTROPHE
  code === 0x2018 || // ‘ LEFT SINGLE QUOTATION MARK
  code === 0x2019; // ’ RIGHT SINGLE QUOTATION MARK

const isTokenBoundary = (code: number): boolean =>
  isSpace(code) ||
  isDash(code) ||
  code === 0x28 || // (
  code === 0x29 || // )
  code === 0x2c || // ,
  code === 0x2f; // /

function skipSpaces(text: string, from: number): number {
  let i = from;
  while (i < text.length && isSpace(text.charCodeAt(i))) i++;
  return i;
}

/**
 * Collapse dash variants (`-`, `–`, `—`, `‑`, `−`) and any immediately surrounding whitespace
 * to `-` in a single linear pass — avoiding unanchored `\s*` regex backtracking on whitespace runs.
 */
function collapseDashes(text: string): string {
  let hasDash = false;
  for (let i = 0; i < text.length; i++) {
    if (isDash(text.charCodeAt(i))) {
      hasDash = true;
      break;
    }
  }
  if (!hasDash) return text;
  const parts: string[] = [];
  let segStart = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    const afterSpace = isSpace(code) ? skipSpaces(text, i + 1) : i;
    if (afterSpace < text.length && isDash(text.charCodeAt(afterSpace))) {
      if (i > segStart) parts.push(text.slice(segStart, i));
      parts.push('-');
      i = skipSpaces(text, afterSpace + 1);
      segStart = i;
    } else {
      i = Math.max(afterSpace, i + 1);
    }
  }
  if (segStart < text.length) parts.push(text.slice(segStart));
  return parts.join('');
}

/**
 * Fold caller input for vocabulary lookup: strip pre-existing combining marks before NFD to
 * prevent quadratic canonical reordering, strip decomposed diacritics, lowercase, and collapse
 * dash variants with optional surrounding whitespace to `-`. Returns `''` when stripping
 * combining marks empties the needle or exposes leading/trailing whitespace (orphaned marks),
 * so junk inputs keep only fixed case fallbacks instead of matching bare suffixes or spaces.
 */
function foldBase(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const folded = NON_ASCII.test(trimmed)
    ? trimmed.replace(COMBINING_MARK, '').normalize('NFD').replace(COMBINING_MARK, '').toLowerCase()
    : trimmed.toLowerCase();
  return !folded || folded !== folded.trim() ? '' : folded;
}

function foldNeedle(input: string): string {
  const folded = foldBase(input);
  return folded ? collapseDashes(folded) : '';
}

function afterDots(text: string, pos: number): number {
  let end = pos;
  while (end < text.length && text.charCodeAt(end) === 0x2e) end++;
  return end;
}

const atTokenEnd = (text: string, pos: number): boolean =>
  pos === text.length || isTokenBoundary(text.charCodeAt(pos));

/**
 * Recognize a word-initial `saint`/`sainte`/`st`/`ste` prefix at `i` in already-lowercased text:
 * - `sainte` / `sainte.` (at token end) → `'ste.'`
 * - `saint` / `saint.` (at token end) → `'st.'`
 * - `ste.` (at token end) or `ste` followed by whitespace → `'ste.'`
 * - `st.` (at token end) or `st` followed by whitespace → `'st.'`
 * Bare `st` / `ste` without a dot or following whitespace stays literal so unrelated substrings
 * (`Starr`, `West`, `Steuben`, `Custer`) are never broadened.
 */
function matchSaintPrefix(
  text: string,
  i: number,
): { advance: number; canonical: 'st.' | 'ste.' } | undefined {
  if (i > 0 && !isTokenBoundary(text.charCodeAt(i - 1))) return undefined;
  if (text.charCodeAt(i) !== 0x73 /* 's' */) return undefined;

  if (text.startsWith('sainte', i)) {
    const end = afterDots(text, i + 6);
    if (atTokenEnd(text, end)) return { advance: end - i, canonical: 'ste.' };
  }
  if (text.startsWith('saint', i)) {
    const end = afterDots(text, i + 5);
    if (atTokenEnd(text, end)) return { advance: end - i, canonical: 'st.' };
  }
  if (text.startsWith('ste', i)) {
    const pos = i + 3;
    if (pos < text.length && text.charCodeAt(pos) === 0x2e) {
      const end = afterDots(text, pos);
      if (atTokenEnd(text, end)) return { advance: end - i, canonical: 'ste.' };
    } else if (pos < text.length && isSpace(text.charCodeAt(pos))) {
      return { advance: 3, canonical: 'ste.' };
    }
  }
  if (text.startsWith('st', i)) {
    const pos = i + 2;
    if (pos < text.length && text.charCodeAt(pos) === 0x2e) {
      const end = afterDots(text, pos);
      if (atTokenEnd(text, end)) return { advance: end - i, canonical: 'st.' };
    } else if (pos < text.length && isSpace(text.charCodeAt(pos))) {
      return { advance: 2, canonical: 'st.' };
    }
  }
  return undefined;
}

function hasCountyFoldTarget(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      isCountyPunctuation(code) ||
      (code === 0x73 && (i === 0 || isTokenBoundary(text.charCodeAt(i - 1))))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * County-only pass: canonicalize word-initial `saint`/`sainte`/`st`/`ste` prefixes to
 * `st.`/`ste.` and strip remaining `.`, `'`, `‘`, `’` in one linear pass.
 */
function foldCountyTokens(text: string): string {
  if (!hasCountyFoldTarget(text)) return text;
  const parts: string[] = [];
  let segStart = 0;
  let i = 0;
  while (i < text.length) {
    const match = matchSaintPrefix(text, i);
    if (match) {
      if (i > segStart) parts.push(text.slice(segStart, i));
      parts.push(match.canonical);
      i += match.advance;
      segStart = i;
      continue;
    }
    if (isCountyPunctuation(text.charCodeAt(i))) {
      if (i > segStart) parts.push(text.slice(segStart, i));
      i++;
      segStart = i;
      continue;
    }
    i++;
  }
  if (segStart < text.length) parts.push(text.slice(segStart));
  return parts.join('');
}

/**
 * County-only needle folder: base accent/case fold, canonical `st.`/`ste.` + punctuation strip
 * (re-checking for emptied or edge-exposed whitespace before dash collapse so orphaned
 * punctuation like `. County` or `Harris .` keeps only fixed fallbacks), then dash collapse.
 */
function foldCountyNeedle(input: string): string {
  const base = foldBase(input);
  if (!base) return '';
  const folded = foldCountyTokens(base);
  if (!folded || folded !== folded.trim()) return '';
  return collapseDashes(folded);
}

/**
 * Each stored value beside its folded form and per-character UTF-16 `[start, end)` spans back
 * into `value`, so folded matches over accents or spaced dashes slice exact stored substrings.
 */
interface IndexedEntry {
  readonly ends: readonly number[];
  readonly folded: string;
  readonly starts: readonly number[];
  readonly value: string;
}

interface IndexedVocabulary {
  readonly entries: readonly IndexedEntry[];
  /** All `entry.folded` joined with `\0` (absent from every snapshot value) for single-scan `indexOf`. */
  readonly joined: string;
  readonly maxLength: number;
  readonly offsets: readonly number[];
}

function foldWithSpans(value: string): IndexedEntry {
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < value.length) {
    const code = value.charCodeAt(i);
    const afterSpace = isSpace(code) ? skipSpaces(value, i + 1) : i;
    if (afterSpace < value.length && isDash(value.charCodeAt(afterSpace))) {
      const start = i;
      i = skipSpaces(value, afterSpace + 1);
      folded += '-';
      starts.push(start);
      ends.push(i);
      continue;
    }
    if (afterSpace > i) {
      for (let k = i; k < afterSpace; k++) {
        folded += value[k];
        starts.push(k);
        ends.push(k + 1);
      }
      i = afterSpace;
      continue;
    }
    const cp = value.codePointAt(i) as number;
    const width = cp > 0xffff ? 2 : 1;
    const char = value.slice(i, i + width);
    const start = i;
    i += width;
    if (char.replace(COMBINING_MARK, '') === '') {
      if (ends.length > 0) ends[ends.length - 1] = i;
      continue;
    }
    const piece = char.normalize('NFD').replace(COMBINING_MARK, '').toLowerCase();
    for (let k = 0; k < piece.length; k++) {
      folded += piece[k];
      starts.push(start);
      ends.push(i);
    }
  }
  return { value, folded, starts, ends };
}

/**
 * County-only span folder: layers canonical `st.`/`ste.` folding and tight-span `.`/`'`/`‘`/`’`
 * stripping over `foldWithSpans`. Stored `St.`/`Ste.` keep per-character spans so bare `St`/`Ste`
 * stays literal, and stripped punctuation never extends `ends[ends.length - 1]`.
 */
function foldCountyWithSpans(value: string): IndexedEntry {
  const base = foldWithSpans(value);
  const { folded: src, starts: srcStarts, ends: srcEnds } = base;
  if (!hasCountyFoldTarget(src)) return base;
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < src.length) {
    const match = matchSaintPrefix(src, i);
    if (match) {
      const { advance, canonical } = match;
      if (advance === canonical.length && src.slice(i, i + advance) === canonical) {
        for (let k = 0; k < advance; k++) {
          folded += canonical[k];
          starts.push(srcStarts[i + k] as number);
          ends.push(srcEnds[i + k] as number);
        }
      } else {
        const spanStart = srcStarts[i] as number;
        const spanEnd = srcEnds[i + advance - 1] as number;
        const literalLen = Math.min(advance, canonical.length - 1);
        const keepLiteralPrefix = src.startsWith(canonical.slice(0, literalLen), i);
        for (let k = 0; k < canonical.length; k++) {
          folded += canonical[k];
          if (keepLiteralPrefix && k < literalLen) {
            starts.push(srcStarts[i + k] as number);
            ends.push(srcEnds[i + k] as number);
          } else {
            starts.push(spanStart);
            ends.push(spanEnd);
          }
        }
      }
      i += advance;
      continue;
    }
    if (isCountyPunctuation(src.charCodeAt(i))) {
      i++;
      continue;
    }
    folded += src[i];
    starts.push(srcStarts[i] as number);
    ends.push(srcEnds[i] as number);
    i++;
  }
  return { value, folded, starts, ends };
}

function buildIndex(
  values: readonly string[],
  folder: (value: string) => IndexedEntry,
): IndexedVocabulary {
  const entries = values.map(folder);
  const offsets: number[] = [];
  const parts: string[] = [];
  let offset = 0;
  let maxLength = 0;
  for (const entry of entries) {
    offsets.push(offset);
    parts.push(entry.folded);
    offset += entry.folded.length + 1;
    if (entry.folded.length > maxLength) maxLength = entry.folded.length;
  }
  return { entries, joined: parts.join('\0'), maxLength, offsets };
}

const index = (values: readonly string[]): IndexedVocabulary => buildIndex(values, foldWithSpans);
const indexCounty = (values: readonly string[]): IndexedVocabulary =>
  buildIndex(values, foldCountyWithSpans);

/**
 * Keep spellings from older snapshots without equating renamed areas or their boundaries.
 */
const LEGACY_AREAS = [
  'Anchorage (Borough)',
  'Georgetown - Quitman (County)',
  'Hoonah Angoon (Census Area)',
  'Juneau (Borough)',
  'Prince of Wales-Outer Ketchikan (Census Area)',
  'Sitka (Borough)',
  'Yakutat (Borough)',
  'Shakopee Community (Indian Reservation)',
  'Turtle Mountain Indian Reservation',
  'Turtle Mountain Reservation and Trust Lands (& ND)',
  'Umatilla Indian Reservation',
  'Winnebago Indian Reservation',
];

const AREA_TYPES = ['County', 'Parish', 'Borough', 'Census Area', 'Municipio'];
const AREA_SUFFIX = new RegExp(`^(.+) \\(?(${AREA_TYPES.join('|')})\\)?$`);
const AREA_VOCABULARY = indexCounty([
  ...new Set([
    ...PA_COUNTIES,
    ...[...DESIGNATED_AREAS, ...LEGACY_AREAS].flatMap((area) => {
      const typed = AREA_SUFFIX.exec(area);
      return typed ? [`${typed[1]} ${typed[2]}`, `${typed[1]} (${typed[2]})`] : [area];
    }),
  ]),
]);
const INCIDENT_TYPE_VOCABULARY = index(INCIDENT_TYPES);

/**
 * Generate plurals from whole words and suffix phrases (e.g. Ice Storm). Stripping
 * suffixes from arbitrary input would widen fragments like `orms` to `orm`.
 */
const incidentPlurals = new Map<string, string[]>();
for (const { folded: type } of INCIDENT_TYPE_VOCABULARY.entries) {
  for (const word of type.matchAll(/[^ /-]+/g)) {
    for (const term of [word[0], type.slice(word.index)]) {
      if (term.endsWith('s')) continue;
      const forms = storedSpellingsIn(term, INCIDENT_TYPE_VOCABULARY);
      incidentPlurals.set(`${term}s`, forms);
      if (term === 'tornado') incidentPlurals.set('tornadoes', forms);
    }
  }
}
// A literal substring always takes precedence, including after a vocabulary refresh.
for (const plural of incidentPlurals.keys()) {
  if (INCIDENT_TYPE_VOCABULARY.entries.some(({ folded: type }) => type.includes(plural)))
    incidentPlurals.delete(plural);
}

/**
 * Title Case: a letter opening the value or following a space, hyphen, en dash, apostrophe,
 * period, slash, or parenthesis — except `of`, `the`, and `and` after the first word, which
 * OpenFEMA stores lowercase (`St. Louis, City of`, `St. John the Baptist`).
 */
function titleCase(lower: string): string {
  return lower
    .replace(
      /(^|[\s\-–'./(])(\p{Ll})/gu,
      (_, before: string, letter: string) => `${before}${letter.toUpperCase()}`,
    )
    .replace(/(?<=\s)(?:Of|The|And)(?=\s|$)/g, (word) => word.toLowerCase());
}

type Folder = (input: string) => string;

/** Stored spellings only, for a nonblank trimmed input; synthetic aliases need no fallback. */
function storedSpellingsIn(
  input: string,
  vocabulary: IndexedVocabulary,
  fold: Folder = foldNeedle,
): string[] {
  const needle = fold(input);
  if (!needle || needle.length > vocabulary.maxLength || needle.includes('\0')) return [];
  const { entries, joined, offsets } = vocabulary;
  const found = new Set<string>();
  let entryIdx = 0;
  for (let at = joined.indexOf(needle); at !== -1; at = joined.indexOf(needle, at + 1)) {
    let lo = entryIdx;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((offsets[mid] as number) <= at) lo = mid;
      else hi = mid - 1;
    }
    entryIdx = lo;
    const entry = entries[entryIdx] as IndexedEntry;
    const localAt = at - (offsets[entryIdx] as number);
    const start = entry.starts[localAt];
    const end = entry.ends[localAt + needle.length - 1];
    if (start !== undefined && end !== undefined) found.add(entry.value.slice(start, end));
  }
  return [...found].sort();
}

/** Stored spellings followed by fixed case fallbacks, retaining names added after the snapshot. */
function spellingsIn(
  input: string,
  vocabulary: IndexedVocabulary,
  fold: Folder = foldNeedle,
): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  return [
    ...new Set([
      ...storedSpellingsIn(trimmed, vocabulary, fold),
      trimmed,
      lower,
      trimmed.toUpperCase(),
      titleCase(lower),
    ]),
  ];
}

/**
 * Exact-case spellings of a county or other designated-area name, resolved against the
 * declaration `designatedArea` values, both terminal type forms, and PA `county` values.
 * Folds case, accents, dash style/spacing, periods, straight/curly apostrophes, and word-initial
 * `Saint`/`Sainte` ↔ `St.`/`Ste.`. Recognized terminal area types accept either parentheses form,
 * without broadening to a bare name. Unknown counterparts add no synthetic aliases, preserving
 * existing fallbacks and avoiding URL growth for long names that cannot occur in the snapshot.
 * Exact PA spellings are included even where declaration names differ beyond casing.
 */
export function countySpellings(input: string): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const original = spellingsIn(trimmed, AREA_VOCABULARY, foldCountyNeedle);
  const lower = trimmed.toLowerCase();
  for (const type of AREA_TYPES) {
    const parenthesized = ` (${type.toLowerCase()})`;
    const plain = ` ${type.toLowerCase()}`;
    if (lower.endsWith(parenthesized) && trimmed.length > parenthesized.length) {
      const name = trimmed.slice(0, -parenthesized.length);
      if (!foldCountyNeedle(name).trim()) return original;
      const storedType = trimmed.slice(-parenthesized.length + 2, -1);
      return [
        ...new Set([
          ...original,
          ...storedSpellingsIn(`${name} ${storedType}`, AREA_VOCABULARY, foldCountyNeedle),
        ]),
      ];
    }
    if (lower.endsWith(plain) && trimmed.length > plain.length) {
      const name = trimmed.slice(0, -plain.length);
      if (!foldCountyNeedle(name).trim()) return original;
      const storedType = trimmed.slice(-type.length);
      return [
        ...new Set([
          ...original,
          ...storedSpellingsIn(`${name} (${storedType})`, AREA_VOCABULARY, foldCountyNeedle),
        ]),
      ];
    }
  }
  return original;
}

/** Prefer literal matches. A known plural also searches for the stored singular spellings. */
export function incidentTypeSpellings(input: string): string[] {
  const original = spellingsIn(input, INCIDENT_TYPE_VOCABULARY);
  const singular = incidentPlurals.get(foldNeedle(input.trim()));
  if (!singular) return original;
  return [...original, ...singular];
}

/**
 * An OData clause matching `field` against any of `spellings` (non-empty) — a single
 * `substringof`, or several `or`-joined in parentheses so the clause composes with `and`.
 */
export function anySubstringFilter(field: string, spellings: readonly string[]): string {
  const clauses = spellings
    .map((spelling) => `substringof('${escapeODataString(spelling)}', ${field})`)
    .join(' or ');
  return spellings.length === 1 ? clauses : `(${clauses})`;
}
