/**
 * @fileoverview County-level names and exact declaration codes for NFIP.
 * @module tests/services/county-resolver.test
 */
import { describe, expect, it } from 'vitest';
import { resolveCounty } from '@/services/openfema/county-resolver.js';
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
});
