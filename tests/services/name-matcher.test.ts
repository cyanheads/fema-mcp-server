/**
 * @fileoverview Tests for the case-insensitive name matcher — the exact-case spellings it
 * resolves from the bundled OpenFEMA vocabulary, the fixed fallback variants, the OData
 * clause it builds, the worst case over every input, and scan time on caller-sized input.
 * @module tests/services/name-matcher.test
 */

import { describe, expect, it } from 'vitest';
import {
  anySubstringFilter,
  countySpellings,
  incidentTypeSpellings,
} from '@/services/openfema/name-matcher.js';
import {
  DESIGNATED_AREAS,
  INCIDENT_TYPES,
  PA_COUNTIES,
  VOCABULARY_AS_OF,
} from '@/services/openfema/name-vocabulary.js';

const legacyAreas = [
  ['Anchorage', 'Borough'],
  ['Georgetown - Quitman', 'County'],
  ['Hoonah Angoon', 'Census Area'],
  ['Juneau', 'Borough'],
  ['Prince of Wales-Outer Ketchikan', 'Census Area'],
  ['Sitka', 'Borough'],
  ['Yakutat', 'Borough'],
] as const;

const legacyReservations = [
  'Shakopee Community (Indian Reservation)',
  'Turtle Mountain Indian Reservation',
  'Turtle Mountain Reservation and Trust Lands (& ND)',
  'Umatilla Indian Reservation',
  'Winnebago Indian Reservation',
];

const countyVocabulary = [
  ...new Set([
    ...PA_COUNTIES,
    ...legacyReservations,
    ...legacyAreas.flatMap(([name, type]) => [`${name} (${type})`, `${name} ${type}`]),
    ...DESIGNATED_AREAS.flatMap((area) => {
      const typed = /^(.+) \(?(County|Parish|Borough|Census Area|Municipio)\)?$/.exec(area);
      return typed ? [`${typed[1]} ${typed[2]}`, `${typed[1]} (${typed[2]})`] : [area];
    }),
  ]),
];

describe('countySpellings', () => {
  it('retains bare PA names and never invents an unknown Municipio counterpart', () => {
    expect(countySpellings('adjuntas')).toContain('Adjuntas');
    expect(countySpellings('Zqx Municipio')).toEqual([
      'Zqx Municipio',
      'zqx municipio',
      'ZQX MUNICIPIO',
    ]);
  });
  it('matches all Puerto Rico municipios with either terminal spelling but never a bare PA name', () => {
    const municipalities = DESIGNATED_AREAS.filter((area) => area.endsWith(' Municipio'));
    expect(municipalities).toHaveLength(78);
    for (const area of municipalities) {
      const typed = area.replace(' Municipio', ' (Municipio)');
      for (const input of [typed.toLowerCase(), area.toUpperCase()]) {
        const forms = countySpellings(input);
        expect(forms).toContain(area);
        expect(forms).toContain(typed);
        expect(forms).not.toContain(area.replace(' Municipio', ''));
      }
    }
  });
  it('preserves genuine name tokens and precise versus bare substring matching', () => {
    for (const name of [
      'County Line',
      'Lake of the Woods',
      'Lake and Peninsula',
      'County',
      'Census Area',
    ]) {
      expect(countySpellings(name)).toEqual([name, name.toLowerCase(), name.toUpperCase()]);
    }
    expect(countySpellings('harris').some((s) => 'Harrison County'.includes(s))).toBe(true);
    expect(countySpellings('Harris County').some((s) => 'Harrison County'.includes(s))).toBe(false);
  });

  it.each([
    ['Harris', 'County'],
    ['Dade', 'County'],
    ...legacyAreas,
    ['St. John the Baptist', 'Parish'],
    ['Lake and Peninsula', 'Borough'],
    ['Yukon-Koyukuk', 'Census Area'],
  ] as const)(
    'translates terminal %s %s in both directions without broadening (#58)',
    (name, type) => {
      const plain = `${name} ${type}`;
      const parenthesized = `${name} (${type})`;
      for (const form of [plain, parenthesized]) {
        for (const input of [form, form.toLowerCase(), form.toUpperCase(), `  ${form}\t`]) {
          const spellings = countySpellings(input);
          expect(spellings).toContain(plain);
          expect(spellings).toContain(parenthesized);
          expect(spellings).toContain(input.trim());
          expect(spellings).not.toContain(name);
          expect(spellings.some((s) => `${name}son ${type}`.includes(s))).toBe(false);
        }
      }
    },
  );

  it('keeps unknown typed-name fallbacks without synthetic aliases or lost OData quoting (#58)', () => {
    expect(countySpellings("McZqx O'Brien County")).toEqual([
      "McZqx O'Brien County",
      "mczqx o'brien county",
      "MCZQX O'BRIEN COUNTY",
      "Mczqx O'Brien County",
    ]);
    expect(anySubstringFilter('county', countySpellings("McZqx O'Brien County"))).toContain(
      "substringof('McZqx O''Brien County', county)",
    );
  });
  it.each(['LaSalle Parish', 'Chugach REAA'])(
    'resolves PA-specific stored spelling %s in every case (#52)',
    (stored) => {
      for (const input of [stored, stored.toLowerCase(), stored.toUpperCase()]) {
        expect(countySpellings(input)).toContain(stored);
      }
    },
  );
  it('keeps a long unknown county filter byte-identical to its original fallback (#58)', () => {
    const name = 'x'.repeat(1400);
    expect(countySpellings(`${name} County`)).toEqual([
      `${name} County`,
      `${name} county`,
      `${name.toUpperCase()} COUNTY`,
      `X${'x'.repeat(1399)} County`,
    ]);
  });
  it.each([
    ['harris', ['Harris', 'harris', 'HARRIS']],
    ['HARRIS', ['Harris', 'HARRIS', 'harris']],
    ['dekalb', ['DeKalb', 'dekalb', 'DEKALB', 'Dekalb']],
    ['mclean', ['McLean', 'mclean', 'MCLEAN', 'Mclean']],
    ['miami-dade', ['Miami-Dade', 'miami-dade', 'MIAMI-DADE']],
    [
      'st. john the baptist',
      ['St. John the Baptist', 'st. john the baptist', 'ST. JOHN THE BAPTIST'],
    ],
    ["o'brien", ["O'Brien", "o'brien", "O'BRIEN"]],
  ])('resolves %j to the stored spellings first, then the fixed variants', (input, expected) => {
    expect(countySpellings(input)).toEqual(expected);
  });

  it('sends only the fixed variants for a name the snapshot lacks', () => {
    expect(countySpellings('zzqx')).toEqual(['zzqx', 'ZZQX', 'Zzqx']);
    expect(countySpellings('new-name o’ville')).toEqual([
      'new-name o’ville',
      'NEW-NAME O’VILLE',
      'New-Name O’ville',
    ]);
  });

  it('keeps a mixed-case input as given, so a name newer than the snapshot still matches in the casing the caller typed', () => {
    for (const input of ['LaZqxville', 'McZqx']) {
      expect(countySpellings(input)).toContain(input);
      expect(incidentTypeSpellings(input)).toContain(input);
    }
  });

  /**
   * PA's `county` stores `DeKalb County`, `St. John the Baptist Parish`, and `St. Louis, City of`
   * alongside legacy declaration forms like `DeKalb (County)` and `St. John the Baptist (Parish)`.
   * The `<name> <type>` forms resolve from the snapshot and lead the list; the
   * `, City of` / `, Municipality of` and en-dash `Valdez–Cordova` forms resolve directly
   * from the PA snapshot, alongside the declaration-derived forms.
   */
  it.each([
    [
      'dekalb county',
      ['DeKalb County', 'dekalb county', 'DEKALB COUNTY', 'Dekalb County', 'DeKalb (County)'],
    ],
    [
      'MCLEAN COUNTY',
      ['McLean County', 'MCLEAN COUNTY', 'mclean county', 'Mclean County', 'McLean (County)'],
    ],
    [
      'dewitt county',
      ['DeWitt County', 'dewitt county', 'DEWITT COUNTY', 'Dewitt County', 'DeWitt (County)'],
    ],
    [
      'yukon-koyukuk census area',
      [
        'Yukon-Koyukuk Census Area',
        'Yukon–Koyukuk Census Area',
        'yukon-koyukuk census area',
        'YUKON-KOYUKUK CENSUS AREA',
        'Yukon-Koyukuk (Census Area)',
      ],
    ],
    [
      'st. john the baptist parish',
      [
        'St. John the Baptist Parish',
        'st. john the baptist parish',
        'ST. JOHN THE BAPTIST PARISH',
        'St. John the Baptist (Parish)',
      ],
    ],
    ['st. louis, city of', ['St. Louis, City of', 'st. louis, city of', 'ST. LOUIS, CITY OF']],
    [
      'anchorage, municipality of',
      ['Anchorage, Municipality of', 'anchorage, municipality of', 'ANCHORAGE, MUNICIPALITY OF'],
    ],
    [
      'valdez–cordova census area',
      [
        'Valdez-Cordova Census Area',
        'Valdez–Cordova Census Area',
        'valdez–cordova census area',
        'VALDEZ–CORDOVA CENSUS AREA',
        'Valdez-Cordova (Census Area)',
      ],
    ],
  ])('resolves the PA county form %j to %j', (input, expected) => {
    expect(countySpellings(input)).toEqual(expected);
  });

  it('keeps of, the, and and lowercase after the first word of the Title Case variant', () => {
    expect(countySpellings('of zqx the zqy and zqz').at(-1)).toBe('Of Zqx the Zqy and Zqz');
  });

  it('title-cases after a space, hyphen, en dash, apostrophe, period, slash, and parenthesis', () => {
    expect(countySpellings("zq-zq zq–zq zq'zq zq.zq zq/zq (zq)").at(-1)).toBe(
      "Zq-Zq Zq–Zq Zq'Zq Zq.Zq Zq/Zq (Zq)",
    );
  });

  it('trims the input and treats a blank as no filter', () => {
    expect(countySpellings('  Harris \t')).toEqual(countySpellings('Harris'));
    for (const blank of ['', ' ', '\t\n']) expect(countySpellings(blank)).toEqual([]);
  });

  it('folds NFC and NFD accents to stored ASCII and non-ASCII spellings (#79)', () => {
    for (const input of ['Mayagüez', 'Mayagu\u0308ez', 'mayagüez', 'MAYAGÜEZ']) {
      expect(countySpellings(input)).toContain('Mayaguez');
    }
    for (const input of ['Mayagüez (Municipio)', 'Mayagu\u0308ez Municipio']) {
      const forms = countySpellings(input);
      expect(forms).toContain('Mayaguez Municipio');
      expect(forms).toContain('Mayaguez (Municipio)');
      expect(forms).not.toContain('Mayaguez');
    }
    for (const input of ['Doña Ana', 'Don\u0303a Ana', 'Dona Ana', 'dona ana']) {
      const forms = countySpellings(input);
      expect(forms).toContain('Dona Ana');
      expect(forms).toContain('Doña Ana');
    }
    for (const input of ['Dona Ana County', 'Doña Ana County', 'Doña Ana (County)']) {
      const forms = countySpellings(input);
      expect(forms).toContain('Dona Ana County');
      expect(forms).toContain('Doña Ana County');
      expect(forms).toContain('Dona Ana (County)');
    }
    // Accented Spanish spellings for Puerto Rico municipios all reach their ASCII-stored forms.
    for (const [accented, stored] of [
      ['Añasco', 'Anasco'],
      ['Bayamón', 'Bayamon'],
      ['Cataño', 'Catano'],
      ['Comerío', 'Comerio'],
      ['Guánica', 'Guanica'],
      ['Juana Díaz', 'Juana Diaz'],
      ['Loíza', 'Loiza'],
      ['Manatí', 'Manati'],
      ['Mayagüez', 'Mayaguez'],
      ['Peñuelas', 'Penuelas'],
      ['Rincón', 'Rincon'],
      ['Río Grande', 'Rio Grande'],
      ['San Germán', 'San German'],
      ['San Sebastián', 'San Sebastian'],
    ] as const) {
      expect(countySpellings(accented)).toContain(stored);
      expect(countySpellings(`${accented} (Municipio)`)).toContain(`${stored} Municipio`);
    }
  });

  it('folds dash variants and dash spacing across all PA en-dash and legacy spaced-dash entries (#79)', () => {
    for (const dash of ['-', '–', '—', '‑', '−', ' - ', ' – ', ' — ', '  –  ']) {
      const yukon = countySpellings(`Yukon${dash}Koyukuk Census Area`);
      expect(yukon).toContain('Yukon–Koyukuk Census Area');
      expect(yukon).toContain('Yukon-Koyukuk Census Area');
      expect(yukon).toContain('Yukon-Koyukuk (Census Area)');

      const pow = countySpellings(`Prince of Wales${dash}Hyder Census Area`);
      expect(pow).toContain('Prince of Wales – Hyder Census Area');
      expect(pow).toContain('Prince of Wales-Hyder Census Area');
      expect(pow).toContain('Prince of Wales-Hyder (Census Area)');

      const hoonah = countySpellings(`Hoonah${dash}Angoon Census Area`);
      expect(hoonah).toContain('Hoonah–Angoon Census Area');
      expect(hoonah).toContain('Hoonah-Angoon Census Area');
      expect(hoonah).toContain('Hoonah-Angoon (Census Area)');

      const valdez = countySpellings(`Valdez${dash}Cordova Census Area`);
      expect(valdez).toContain('Valdez–Cordova Census Area');
      expect(valdez).toContain('Valdez-Cordova Census Area');
      expect(valdez).toContain('Valdez-Cordova (Census Area)');

      const georgetown = countySpellings(`Georgetown${dash}Quitman County`);
      expect(georgetown).toContain('Georgetown - Quitman County');
      expect(georgetown).toContain('Georgetown - Quitman (County)');
    }
    // Dash folding also handles spaced-dash prefix/suffix slices cleanly and never equates dashes with spaces.
    expect(countySpellings('Prince of Wales-Hyder')).toContain('Prince of Wales – Hyder');
    expect(countySpellings('Prince of Wales – Hyder (Census Area)')).toContain(
      'Prince of Wales – Hyder Census Area',
    );
    expect(countySpellings('Hoonah Angoon')).not.toContain('Hoonah–Angoon');
    expect(countySpellings('Miami Dade')).not.toContain('Miami-Dade');
  });

  it('guards combining-mark-only needles and orphaned mark prefixes/suffixes from widening matches (#79)', () => {
    for (const marks of ['\u0301', '\u0301\u0308', '  \u0301  ', '\u0301 \u0302']) {
      const forms = countySpellings(marks);
      expect(forms).toEqual([marks.trim()]);
    }
    // Combining-mark-only prefixes before a type word or word must keep only fixed case fallbacks (parity with v0.8.0).
    for (const input of [
      '\u0301 County',
      '\u0301 (County)',
      '\u0301 Parish',
      '\u0301 Borough',
      '\u0301 Census Area',
      '\u0301 Municipio',
      '\u0301 - Hyder',
      'Harris \u0301',
    ]) {
      const forms = countySpellings(input);
      expect(forms).not.toContain(' County');
      expect(forms).not.toContain(' (County)');
      expect(forms).not.toContain(' Parish');
      expect(forms).not.toContain(' Borough');
      expect(forms).not.toContain(' Census Area');
      expect(forms).not.toContain(' Municipio');
      expect(forms).not.toContain(' - Hyder');
      expect(forms).not.toContain('-Hyder');
      expect(forms).not.toContain('Harris ');
      expect(forms.every((f) => f.includes('\u0301'))).toBe(true);
    }
    expect(incidentTypeSpellings('\u0301 Storm')).not.toContain(' Storm');
    expect(incidentTypeSpellings('\u0301 Storm').every((f) => f.includes('\u0301'))).toBe(true);
    // Surrounding spaces on normal accented/plain inputs still trim and match normally.
    expect(countySpellings('  Mayagüez  ')).toContain('Mayaguez');
    expect(countySpellings('  Mayagu\u0308ez  ')).toContain('Mayaguez');
    expect(countySpellings('County')).toContain('County');
  });
});

describe('incidentTypeSpellings', () => {
  it('matches plural incident names and words as their singular substrings (#73)', () => {
    expect(INCIDENT_TYPES).toContain('Explosion');
    const pairs = [
      ...INCIDENT_TYPES.filter((type) => !type.endsWith('s')).map(
        (type) => [`${type}s`, type] as const,
      ),
      ['tornadoes', 'Tornado'],
      ['storms', 'Storm'],
      ['ice storms', 'Ice Storm'],
      ['breaks', 'Break'],
      ['causes', 'Cause'],
      ['depressions', 'Depression'],
      ['eruptions', 'Eruption'],
      ['landslides', 'Landslide'],
      ['dams', 'Dam'],
      ['levees', 'Levee'],
      ['levee breaks', 'Levee Break'],
    ] as const;
    for (const [plural, singular] of pairs) {
      const expected = INCIDENT_TYPES.filter((type) =>
        type.toLowerCase().includes(singular.toLowerCase()),
      );
      for (const term of [plural, plural.toUpperCase(), plural.toLowerCase(), `  ${plural}  `]) {
        const forms = incidentTypeSpellings(term);
        expect(forms).toContain(term.trim());
        expect(forms.length).toBeLessThanOrEqual(6);
        expect(
          INCIDENT_TYPES.filter((type) => forms.some((form) => type.includes(form))),
          term,
        ).toEqual(expected);
      }
    }
  });
  it.each([
    'Winds',
    'Fishing Losses',
    'Toxic Substances',
    'orr',
    'es',
    'as',
    'orms',
    'fireside',
    'floodes',
    'windss',
  ])('preserves literal matches and unrelated fragments for %s', (input) => {
    const actual = incidentTypeSpellings(input);
    expect(actual).toContain(input);
    expect(INCIDENT_TYPES.filter((type) => actual.some((form) => type.includes(form)))).toEqual(
      INCIDENT_TYPES.filter((type) => type.toLowerCase().includes(input.toLowerCase())),
    );
  });
  it.each([
    ['hurricane', ['Hurricane', 'hurricane', 'HURRICANE']],
    ['HURRICANE', ['Hurricane', 'HURRICANE', 'hurricane']],
    ['storm', ['Storm', 'storm', 'STORM']],
    ['severe storm', ['Severe Storm', 'severe storm', 'SEVERE STORM']],
  ])('resolves %j to %j', (input, expected) => {
    expect(incidentTypeSpellings(input)).toEqual(expected);
  });

  it('storm reaches every stored type containing it in any case, Snowstorm included', () => {
    const spellings = incidentTypeSpellings('storm');
    const matched = INCIDENT_TYPES.filter((type) => spellings.some((s) => type.includes(s)));
    expect(matched).toEqual(INCIDENT_TYPES.filter((type) => /storm/i.test(type)));
    expect(matched).toContain('Snowstorm');
    expect(matched).toContain('Severe Storm');
  });

  it('treats a blank as no filter', () => {
    expect(incidentTypeSpellings('   ')).toEqual([]);
  });
});

describe('anySubstringFilter', () => {
  it('sends one spelling as a bare substringof', () => {
    expect(anySubstringFilter('county', ['Harris'])).toBe("substringof('Harris', county)");
  });

  it('or-joins several in parentheses and escapes single quotes', () => {
    expect(anySubstringFilter('designatedArea', countySpellings("o'brien"))).toBe(
      "(substringof('O''Brien', designatedArea) or substringof('o''brien', designatedArea) or substringof('O''BRIEN', designatedArea))",
    );
  });
});

describe('name vocabulary snapshot', () => {
  it('records the date it was read', () => {
    expect(VOCABULARY_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each([
    ['DESIGNATED_AREAS', DESIGNATED_AREAS],
    ['INCIDENT_TYPES', INCIDENT_TYPES],
    ['PA_COUNTIES', PA_COUNTIES],
  ])('%s is sorted, distinct, non-blank, and keeps its length when lowercased', (_, values) => {
    expect(values.length).toBeGreaterThan(0);
    expect(new Set(values).size).toBe(values.length);
    expect([...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(values);
    for (const value of values) {
      expect(value.trim()).not.toBe('');
      expect(value.toLowerCase()).toHaveLength(value.length);
    }
  });
});

/**
 * The most distinct stored forms any folded substring can resolve to in a vocabulary: every
 * span-mapped folded substring of every stored value, grouped by its folded key.
 */
function mostStoredForms(vocabulary: readonly string[]): number {
  const isDash = (c: number) =>
    c === 0x2d || c === 0x2011 || c === 0x2013 || c === 0x2014 || c === 0x2212;
  const isSpace = (c: number) => c === 0x20 || (c >= 0x09 && c <= 0x0d);
  const forms = new Map<string, Set<string>>();
  for (const value of vocabulary) {
    let folded = '';
    const starts: number[] = [];
    const ends: number[] = [];
    let i = 0;
    while (i < value.length) {
      const code = value.charCodeAt(i);
      if (isDash(code)) {
        const start = i;
        i++;
        while (i < value.length && isSpace(value.charCodeAt(i))) i++;
        folded += '-';
        starts.push(start);
        ends.push(i);
        continue;
      }
      if (isSpace(code)) {
        let ws = i + 1;
        while (ws < value.length && isSpace(value.charCodeAt(ws))) ws++;
        if (ws < value.length && isDash(value.charCodeAt(ws))) {
          const start = i;
          i = ws + 1;
          while (i < value.length && isSpace(value.charCodeAt(i))) i++;
          folded += '-';
          starts.push(start);
          ends.push(i);
          continue;
        }
        for (let k = i; k < ws; k++) {
          folded += value[k];
          starts.push(k);
          ends.push(k + 1);
        }
        i = ws;
        continue;
      }
      const piece = (value[i] as string).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      for (let k = 0; k < piece.length; k++) {
        folded += piece[k];
        starts.push(i);
        ends.push(i + 1);
      }
      i++;
    }
    for (let start = 0; start < folded.length; start++) {
      for (let end = start + 1; end <= folded.length; end++) {
        const key = folded.slice(start, end);
        const form = value.slice(starts[start], ends[end - 1]);
        const seen = forms.get(key) ?? new Set<string>();
        seen.add(form);
        forms.set(key, seen);
      }
    }
  }
  let most = 0;
  for (const seen of forms.values()) most = Math.max(most, seen.size);
  return most;
}

/** Every 1- and 2-character input over the characters the vocabulary holds. */
function shortInputs(vocabulary: readonly string[]): string[] {
  const chars = [...new Set(vocabulary.join('').toLowerCase())];
  return [...chars, ...chars.flatMap((a) => chars.map((b) => `${a}${b}`))];
}

describe('worst case over every input', () => {
  /**
   * Any input resolves to at most the stored forms of one folded string plus four fixed
   * variants (as given, lower, UPPER, Title): with these snapshot maxima, at most 8 county and
   * 6 incident-type spellings. A terminal county type adds at most four stored forms,
   * so the county bound becomes 12, still below OpenFEMA's 100-level nesting limit.
   */
  it('the snapshot holds at most 4 stored forms of any folded county substring and 2 of any incident-type substring', () => {
    expect(mostStoredForms(countyVocabulary)).toBe(4); // "on", "ap", "up", "-"
    expect(mostStoredForms(INCIDENT_TYPES)).toBe(2); // "b": B, b
  });

  it('1- and 2-character inputs, the most ambiguous, resolve to at most 6 spellings (4 for ASCII)', () => {
    let maxAscii = 0;
    let maxAll = 0;
    for (const base of shortInputs(countyVocabulary)) {
      const ascii = /^[\x00-\x7f]+$/.test(base);
      for (const input of [base, base.toUpperCase()]) {
        const count = countySpellings(input).length;
        if (count > maxAll) maxAll = count;
        if (ascii && count > maxAscii) maxAscii = count;
      }
    }
    const maxIncident = Math.max(
      ...shortInputs(INCIDENT_TYPES)
        .flatMap((input) => [input, input.toUpperCase()])
        .map((i) => incidentTypeSpellings(i).length),
    );
    expect(maxAscii).toBe(4);
    expect(maxAll).toBe(6); // e.g., "oñ": ON, On, on, oñ + OÑ, Oñ
    expect(maxIncident).toBe(3);
  });

  it('keeps worst-case encoded OData URLs for every stored county well below OpenFEMA’s ~8,900-char limit (#79)', () => {
    let maxUrl = 0;
    for (const stored of countyVocabulary) {
      const filter = anySubstringFilter('designatedArea', countySpellings(stored));
      const urlLen =
        'https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries?$inlinecount=allpages&$top=10000&$orderby=declarationDate%20desc&$filter='
          .length + encodeURIComponent(filter).length;
      if (urlLen > maxUrl) maxUrl = urlLen;
    }
    expect(maxUrl).toBeLessThan(1_500);
  });
});

/** Each spelling scans the vocabulary. Alphabetical groups keep exhaustive failures localized. */
for (const [initial, counties] of Map.groupBy(countyVocabulary, (name) =>
  name.charAt(0).toUpperCase(),
)) {
  it(`reaches each stored county beginning with ${initial} in every case within the 12-term bound (#52)`, () => {
    const failures = [];
    for (const stored of counties) {
      for (const input of [stored, stored.toLowerCase(), stored.toUpperCase()]) {
        const spellings = countySpellings(input);
        if (spellings.length > 12 || !spellings.some((spelling) => stored.includes(spelling))) {
          failures.push({ stored, input, spellings });
        }
      }
    }
    expect(failures).toEqual([]);
  });
}

it('keeps bare county searches as substring matches (#52)', () => {
  const spellings = countySpellings('harris');
  expect(spellings.some((spelling) => 'Harris County'.includes(spelling))).toBe(true);
  expect(spellings.some((spelling) => 'Harrison County'.includes(spelling))).toBe(true);
});

/** Thread CPU milliseconds for `fn`, the least of three runs. */
function cpuMs(fn: () => void): number {
  let best = Number.POSITIVE_INFINITY;
  for (let run = 0; run < 3; run++) {
    const start = process.threadCpuUsage();
    fn();
    const used = process.threadCpuUsage(start);
    best = Math.min(best, (used.user + used.system) / 1000);
  }
  return best;
}

describe('scan time on caller-sized input', () => {
  it.each([
    ['repeated openers', (n: number) => '('.repeat(n)],
    [
      'overlapping type prefixes',
      (n: number) => 'County (County '.repeat(Math.ceil(n / 15)).slice(0, n),
    ],
    ['a long line ending in a newline', (n: number) => `${'x'.repeat(n)}\n`],
    ['line breaks throughout', (n: number) => 'x\n'.repeat(n / 2)],
    ['repeated CRLF breaks', (n: number) => '  \r\n'.repeat(n / 4)],
    ['a long whitespace run', (n: number) => `${' '.repeat(n)}x`],
    ['a long whitespace run before a dash', (n: number) => `${' '.repeat(n)}-`],
    ['repeated spaced dashes', (n: number) => ' - '.repeat(Math.ceil(n / 3)).slice(0, n)],
    ['long combining-mark run', (n: number) => `a${'\u0301'.repeat(n)}`],
    ['combining-mark-only run', (n: number) => '\u0301'.repeat(n)],
    ['a plain suffix', (n: number) => `${'x'.repeat(n)} County`],
    ['a parenthesized suffix', (n: number) => `${'x'.repeat(n)} (County)`],
  ])(
    'keeps folding and suffix scanning linear on %s (#58, #79)',
    (_, make) => {
      const baseInput = make(5_000);
      for (const size of [20_000, 80_000, 320_000]) {
        const input = make(size);
        const result = countySpellings(input);
        if (input.trim()) expect(result).toContain(input.trim());
        expect(result.length).toBeLessThanOrEqual(8);
        // Re-time the 5k baseline right beside each larger size to isolate runtime drift.
        const base = cpuMs(() => {
          for (let sample = 0; sample < 3; sample++) countySpellings(baseInput);
        });
        const elapsed = cpuMs(() => {
          for (let sample = 0; sample < 3; sample++) countySpellings(input);
        });
        expect(elapsed).toBeLessThan(1_000);
        expect(elapsed / Math.max(base, 0.05)).toBeLessThan(256);
      }
    },
    0,
  );
  it.each([
    ['a digit run', (n: number) => '1'.repeat(n), 320_000],
    ['separators before every letter', (n: number) => 'a-'.repeat(n / 2), 80_000],
  ])(
    'grows linearly on %s',
    (_, make, largest) => {
      const smallest = largest / 64;
      const small = cpuMs(() => countySpellings(make(smallest)));
      const large = cpuMs(() => countySpellings(make(largest)));
      expect(large / Math.max(small, 0.05)).toBeLessThan(256);
      expect(large).toBeLessThan(500);
    },
    0,
  );
});
