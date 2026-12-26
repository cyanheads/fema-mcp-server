/**
 * @fileoverview Case-insensitive name matching for OpenFEMA's case-sensitive `substringof`.
 * OpenFEMA has no case-folding filter function, so a caller's name is resolved to the
 * exact-case substrings that occur in the stored values (a bundled snapshot), plus fixed
 * lower/UPPER/Title variants for values stored after the snapshot was read. Sending each as
 * an `or`-joined `substringof` keeps substring semantics with no extra request.
 * @module services/openfema/name-matcher
 */

import { DESIGNATED_AREAS, INCIDENT_TYPES, PA_COUNTIES } from './name-vocabulary.js';
import { escapeODataString } from './openfema-service.js';

/**
 * Each stored value beside its lowercased form. The generator verifies that lowercasing
 * preserves lengths, so match positions in the lowered form also index the stored value.
 */
type IndexedVocabulary = readonly (readonly [value: string, lowered: string])[];

const index = (values: readonly string[]): IndexedVocabulary =>
  values.map((value) => [value, value.toLowerCase()] as const);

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
const AREA_VOCABULARY = index([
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
for (const [, type] of INCIDENT_TYPE_VOCABULARY) {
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
  if (INCIDENT_TYPE_VOCABULARY.some(([, type]) => type.includes(plural)))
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

/** Stored spellings only, for a nonblank trimmed input; synthetic aliases need no fallback. */
function storedSpellingsIn(input: string, vocabulary: IndexedVocabulary): string[] {
  const lower = input.toLowerCase();
  const found = new Set<string>();
  for (const [value, lowered] of vocabulary) {
    for (let at = lowered.indexOf(lower); at !== -1; at = lowered.indexOf(lower, at + 1)) {
      found.add(value.slice(at, at + lower.length));
    }
  }
  return [...found].sort();
}

/** Stored spellings followed by fixed case fallbacks, retaining names added after the snapshot. */
function spellingsIn(input: string, vocabulary: IndexedVocabulary): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  return [
    ...new Set([
      ...storedSpellingsIn(trimmed, vocabulary),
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
 * Recognized terminal area types accept either parentheses form, without broadening to a
 * bare name. Unknown counterparts add no synthetic aliases, preserving existing fallbacks
 * and avoiding URL growth for long names that cannot occur in the snapshot.
 * Exact PA spellings are included even where declaration names differ beyond casing.
 */
export function countySpellings(input: string): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const original = spellingsIn(trimmed, AREA_VOCABULARY);
  const lower = trimmed.toLowerCase();
  for (const type of AREA_TYPES) {
    const parenthesized = ` (${type.toLowerCase()})`;
    const plain = ` ${type.toLowerCase()}`;
    if (lower.endsWith(parenthesized) && trimmed.length > parenthesized.length) {
      const name = trimmed.slice(0, -parenthesized.length);
      const storedType = trimmed.slice(-parenthesized.length + 2, -1);
      return [
        ...new Set([...original, ...storedSpellingsIn(`${name} ${storedType}`, AREA_VOCABULARY)]),
      ];
    }
    if (lower.endsWith(plain) && trimmed.length > plain.length) {
      const name = trimmed.slice(0, -plain.length);
      const storedType = trimmed.slice(-type.length);
      return [
        ...new Set([...original, ...storedSpellingsIn(`${name} (${storedType})`, AREA_VOCABULARY)]),
      ];
    }
  }
  return original;
}

/** Prefer literal matches. A known plural also searches for the stored singular spellings. */
export function incidentTypeSpellings(input: string): string[] {
  const original = spellingsIn(input, INCIDENT_TYPE_VOCABULARY);
  const singular = incidentPlurals.get(input.trim().toLowerCase());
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
