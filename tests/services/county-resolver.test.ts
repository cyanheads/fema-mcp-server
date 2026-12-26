/**
 * @fileoverview County-level names and exact declaration codes for NFIP.
 * @module tests/services/county-resolver.test
 */
import { describe, expect, it } from 'vitest';
import { resolveCounty, suggestCounties } from '@/services/openfema/county-resolver.js';
import { COUNTY_CODES } from '@/services/openfema/name-vocabulary.js';

describe('NFIP county resolution', () => {
  it.each([
    ['LA', 'Livingston Parish', '22063'],
    ['LA', 'LaSalle (Parish)', '22059'],
    ['TX', 'La Salle', '48283'],
    ['TX', 'Harris', '48201'],
    ['TX', 'Harrison', '48203'],
    ['SD', 'Lincoln', '46083'],
    ['PR', 'ADJUNTAS (MUNICIPIO)', '72001'],
    ['PR', 'Añasco', '72011'],
    ['AK', 'Juneau', '02110'],
    ['AK', 'Juneau (City and Borough)', '02110'],
    ['AK', 'Lake and Peninsula (Borough)', '02164'],
    ['AK', 'Nome Census Area', '02180'],
    ['AK', 'Anchorage Municipality', '02020'],
    ['AS', "Manu'a District", '60020'],
    ['AS', 'Eastern', '60010'],
    ['AS', 'Western (District)', '60050'],
    ['NV', 'Carson City', '32510'],
    ['DC', 'District of Columbia (County-equivalent)', '11001'],
    ['VA', 'James City', '51095'],
    ['VA', 'Charles City County', '51036'],
    ['VA', 'Bedford city', '51515'],
    ['MD', 'Baltimore County', '24005'],
    ['MD', 'Baltimore (city)', '24510'],
    ['FL', 'Dade County', '12086'],
    ['FL', 'Miami-Dade', '12086'],
    ['FM', 'Chuuk', '64002'],
    ['FM', 'Truk', '64002'],
  ])('resolves %s %s', (state, input, code) => {
    expect(resolveCounty(state, input).map((c) => c.code)).toEqual([code]);
  });
  it.each([
    ['TX', 'Harris Parish'],
    ['TX', 'Harri'],
    ['TX', 'Harris (County'],
    ['TX', 'Statewide'],
    ['AK', 'Juneau City'],
    ['AK', 'Chugach School District'],
    ['AK', 'Yakutat City and Borough School District'],
    ['VA', 'James'],
    ['SD', 'Albion'],
    ['FM', 'Pingelap (Municipality)'],
    ['MH', 'Aur'],
    ['MO', 'Kansas City'],
    ['MO', 'Jefferson City'],
    ['LA', 'Ward 9 (Police Jury Ward)'],
    ['AZ', 'Gila Bend Indian Reservation'],
  ])('excludes %s %s', (state, input) => {
    expect(resolveCounty(state, input)).toEqual([]);
  });
  it('keeps historical city codes separate', () => {
    expect(resolveCounty('VA', 'Bedford')).toEqual([
      { name: 'Bedford County', code: '51019' },
      { name: 'Bedford city', code: '51515' },
    ]);
  });
  it('resolves every typed snapshot name in either form and never selects a statewide code', () => {
    const failures = [];
    for (const [state, code, name, type] of COUNTY_CODES) {
      for (const input of [name, `${name} ${type}`, `${name} (${type})`]) {
        const matches = resolveCounty(state, input.toUpperCase());
        if (code.endsWith('000') || !matches.some((m) => m.code === code))
          failures.push([state, code, input]);
      }
    }
    expect(failures).toEqual([]);
  });

  it.each([
    ['VI', 'St. Croix', '78010'],
    ['VI', 'St Croix', '78010'],
    ['VI', 'Saint Croix', '78010'],
    ['VI', 'St. Croix County-equivalent', '78010'],
    ['VI', 'St. Croix (County-equivalent)', '78010'],
    ['VI', 'St. John', '78020'],
    ['VI', 'St John (County-equivalent)', '78020'],
    ['VI', 'St. Thomas', '78030'],
    ['VI', 'Saint Thomas County–equivalent', '78030'],
    ['LA', 'St Tammany Parish', '22103'],
    ['LA', 'Saint Tammany (Parish)', '22103'],
    ['MD', 'Prince Georges County', '24033'],
    ['MD', 'Prince George’s County', '24033'],
    ['MD', 'Queen Annes', '24035'],
    ['MD', 'Saint Marys County', '24037'],
    ['MD', 'Saint Mary’s (County)', '24037'],
    ['FL', 'Saint Johns County', '12109'],
    ['FL', 'St Johns', '12109'],
    ['IA', 'OBrien', '19141'],
    ['IA', 'O’Brien County', '19141'],
    ['AS', 'Manua District', '60020'],
    ['MP', 'Northern Mariana Isl', '69010'],
    ['MO', 'Ste Genevieve', '29186'],
    ['MO', 'Sainte Genevieve', '29186'],
    ['MO', 'Sainte Genevieve (County)', '29186'],
    ['MO', 'Sainte. Genevieve County', '29186'],
    ['MO', 'Saint Louis County', '29189'],
    ['MO', 'Saint Louis city', '29510'],
    ['FL', 'Miami Dade', '12086'],
    ['AK', 'Yukon–Koyukuk Census Area', '02290'],
    ['AK', 'Yukon—Koyukuk (Census Area)', '02290'],
    ['AK', 'Prince of Wales – Hyder (Census Area)', '02198'],
    ['AK', 'Pr of Wales Outer Ketchikan', '02201'],
    ['PR', 'Mayagüez (Municipio)', '72097'],
    ['PR', 'Mayagu\u0308ez (Municipio)', '72097'],
  ])(
    'resolves punctuation, dash, Saint/Sainte, and VI Island variants: %s %s (#80)',
    (state, input, code) => {
      expect(resolveCounty(state, input).map((c) => c.code)).toEqual([code]);
    },
  );

  it('keeps Saint Louis ambiguous in MO and rejects non-VI Island drops and invalid forms (#80)', () => {
    expect(resolveCounty('MO', 'Saint Louis')).toEqual([
      { name: 'St. Louis County', code: '29189' },
      { name: 'St. Louis city', code: '29510' },
    ]);
    for (const [state, input] of [
      ['VI', 'St. Croix County'],
      ['VI', 'Croix'],
      ['MD', 'Prince George'],
      ['FL', 'St John'],
      ['FL', 'St. Johns Parish'],
      ['MO', 'St Genevieve'],
      ['AK', 'Kodiak'],
      ['IL', 'Rock'],
      ['AS', 'Rose'],
      ['AS', 'Swains'],
    ] as const) {
      expect(resolveCounty(state, input), `${state} ${input}`).toEqual([]);
    }
    expect(resolveCounty('WA', 'Island County').map((c) => c.code)).toEqual(['53029']);
    expect(resolveCounty('AK', 'Kodiak Island Borough').map((c) => c.code)).toEqual(['02150']);
    // Leading Saint/Sainte folding must require a word boundary so unrelated prefixes are untouched.
    expect(resolveCounty('FL', 'Saints Johns County')).toEqual([]);
    expect(resolveCounty('FL', 'Saintly Johns County')).toEqual([]);
  });

  it('resolves every dotted, apostrophe, hyphenated, and St./Ste. snapshot entry across variants (#80)', () => {
    const dotted = COUNTY_CODES.filter(([, , name]) => name.includes('.'));
    const apostrophe = COUNTY_CODES.filter(([, , name]) => name.includes("'"));
    const hyphenated = COUNTY_CODES.filter(([, , name]) => name.includes('-'));
    expect(dotted).toHaveLength(32);
    expect(apostrophe).toHaveLength(5);
    expect(hyphenated).toHaveLength(8);

    for (const [state, code, name, type] of dotted) {
      const noDot = name.replaceAll('.', '');
      expect(resolveCounty(state, `${noDot} ${type}`).map((c) => c.code)).toEqual([code]);
      if (name.startsWith('St. ')) {
        const saint = `Saint ${name.slice(4)}`;
        expect(resolveCounty(state, `${saint} ${type}`).map((c) => c.code)).toEqual([code]);
      }
      if (name.startsWith('Ste. ')) {
        const sainte = `Sainte ${name.slice(5)}`;
        expect(resolveCounty(state, `${sainte} ${type}`).map((c) => c.code)).toEqual([code]);
      }
    }
    for (const [state, code, name, type] of apostrophe) {
      expect(
        resolveCounty(state, `${name.replaceAll("'", '')} ${type}`).map((c) => c.code),
      ).toEqual([code]);
      expect(
        resolveCounty(state, `${name.replaceAll("'", '’')} ${type}`).map((c) => c.code),
      ).toEqual([code]);
    }
    for (const [state, code, name, type] of hyphenated) {
      for (const sep of [' ', '–', '—', '‑', '−', ' – ']) {
        expect(
          resolveCounty(state, `${name.replaceAll('-', sep)} ${type}`).map((c) => c.code),
        ).toEqual([code]);
      }
    }
  });

  it('introduces zero new collisions or ambiguities across all 3,268 snapshot entries (#80)', () => {
    const ambiguous = new Set<string>();
    for (const [state, code, name, type] of COUNTY_CODES) {
      for (const input of [name, `${name} ${type}`, `${name} (${type})`]) {
        const matches = resolveCounty(state, input);
        expect(matches.some((m) => m.code === code)).toBe(true);
        if (matches.length > 1) {
          ambiguous.add(`${state}:${input.toLowerCase()}`);
        }
      }
    }
    expect([...ambiguous].sort()).toEqual([
      'MD:baltimore',
      'MO:st. louis',
      'VA:bedford',
      'VA:fairfax',
      'VA:franklin',
      'VA:richmond',
      'VA:roanoke',
    ]);
  });
});

describe('NFIP close-match suggestions (#80)', () => {
  it.each([
    ['TX', 'Harris Parish', ['48201']],
    ['TX', 'Harris (County', ['48201']],
    ['TX', 'Bee Parish', ['48025']],
    ['VI', 'St. Croix County', ['78010']],
    ['FL', 'St. Johns Parish', ['12109']],
    ['FL', 'Miami-Dade Parish', ['12086']],
  ])(
    'Tier 1 exact normalized base after stripping non-city type: %s %s -> %j',
    (state, input, codes) => {
      expect(suggestCounties(state, input).map((c) => c.code)).toEqual(codes);
    },
  );

  it.each([
    ['TX', 'Harri', ['48201', '48203']],
    ['AK', 'Juneau City', ['02110']],
    ['MD', 'Prince George', ['24033']],
    ['AK', 'Prince of Wales', ['02198']],
    ['VA', 'James', ['51095']],
    ['PR', 'Mayague', ['72097']],
    ['FL', 'St John', ['12109']],
  ])('Tier 2 base/full prefix (len >= 4): %s %s -> %j', (state, input, codes) => {
    expect(suggestCounties(state, input).map((c) => c.code)).toEqual(codes);
  });

  it.each([
    ['LA', 'St Tamany Parish', ['22103']],
    ['TX', 'Harrs County', ['48201']],
    ['MO', 'St Genevieve', ['29186']],
  ])('Tier 3 bounded Levenshtein: %s %s -> %j', (state, input, codes) => {
    expect(suggestCounties(state, input).map((c) => c.code)).toEqual(codes);
  });

  it('caps suggestions at 5, ranks closer edits first, and deduplicates by FIPS code', () => {
    // 'Marison' in TX has >5 counties within edit distance 2 (dist 1: Madison, Marion;
    // dist 2: Carson, Harrison, Martin, Mason, ...), exercising the 5-item cap and distance sort.
    const suggestions = suggestCounties('TX', 'Marison');
    expect(suggestions).toHaveLength(5);
    expect(new Set(suggestions.map((c) => c.code)).size).toBe(5);
    expect(suggestions.slice(0, 2).map((c) => c.name)).toEqual(['Madison County', 'Marion County']);
    // Normalized base 'st' has length 2 (< 4) and returns no suggestions.
    expect(suggestCounties('LA', 'St. ')).toEqual([]);
  });

  it.each([
    ['MO', 'Jefferson City'],
    ['MO', 'Kansas City'],
    ['IA', 'Iowa City'],
    ['IA', 'Sioux City'],
    ['SD', 'Rapid City'],
    ['SD', 'Albion'],
    ['NJ', 'Jersey City'],
    ['NJ', 'Atlantic City'],
    ['KS', 'Dodge City'],
    ['KS', 'Garden City'],
    ['MI', 'Bay City'],
    ['TX', 'Statewide'],
    ['AK', 'Chugach School District'],
    ['AK', 'Yakutat City and Borough School District'],
    ['FM', 'Pingelap (Municipality)'],
    ['MH', 'Aur'],
    ['LA', 'Ward 9 (Police Jury Ward)'],
    ['AZ', 'Gila Bend Indian Reservation'],
    ['TX', 'Zzzzzz'],
    ['TX', 'ab'],
    ['ZZ', 'Harris'],
  ])('returns no false match for %s %s', (state, input) => {
    expect(suggestCounties(state, input)).toEqual([]);
  });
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

describe('county-resolver scan time on caller-sized input (#80)', () => {
  it.each([
    ['repeated openers', (n: number) => '('.repeat(n)],
    ['long whitespace run', (n: number) => ' '.repeat(n)],
    ['long whitespace before County', (n: number) => `${' '.repeat(n)}County`],
    ['long dash run', (n: number) => '-'.repeat(n)],
    ['long combining-mark run', (n: number) => `a${'\u0301'.repeat(n)}`],
    ['one long line ending in newline', (n: number) => `${'x'.repeat(n)}\n`],
    ['repeated CRLF breaks', (n: number) => '  \r\n'.repeat(n / 4)],
    ['overlapping type prefixes', (n: number) => 'County '.repeat(Math.ceil(n / 7)).slice(0, n)],
  ])(
    'keeps resolveCounty and suggestCounties linear on %s',
    (_, make) => {
      const baseInput = make(5_000);
      for (const size of [20_000, 80_000, 320_000]) {
        const input = make(size);
        expect(resolveCounty('TX', input)).toEqual([]);
        expect(suggestCounties('TX', input)).toEqual([]);
        const base = cpuMs(() => {
          for (let sample = 0; sample < 3; sample++) {
            resolveCounty('TX', baseInput);
            suggestCounties('TX', baseInput);
          }
        });
        const elapsed = cpuMs(() => {
          for (let sample = 0; sample < 3; sample++) {
            resolveCounty('TX', input);
            suggestCounties('TX', input);
          }
        });
        expect(elapsed).toBeLessThan(1_000);
        expect(elapsed / Math.max(base, 0.05)).toBeLessThan(256);
      }
    },
    0,
  );
});
