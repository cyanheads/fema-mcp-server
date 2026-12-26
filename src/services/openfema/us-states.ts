/**
 * @fileoverview Shared set of valid US state/territory codes accepted by OpenFEMA.
 * @module services/openfema/us-states
 */

/**
 * US state abbreviation → 2-digit FIPS code.
 * Used to normalize a 3-digit county code to the full 5-digit state+county FIPS.
 * Source: ANSI INCITS 38:2009 (formerly FIPS 5-2).
 */
export const STATE_FIPS: Readonly<Partial<Record<string, string>>> = {
  AL: '01',
  AK: '02',
  AZ: '04',
  AR: '05',
  CA: '06',
  CO: '08',
  CT: '09',
  DE: '10',
  DC: '11',
  FL: '12',
  GA: '13',
  HI: '15',
  ID: '16',
  IL: '17',
  IN: '18',
  IA: '19',
  KS: '20',
  KY: '21',
  LA: '22',
  ME: '23',
  MD: '24',
  MA: '25',
  MI: '26',
  MN: '27',
  MS: '28',
  MO: '29',
  MT: '30',
  NE: '31',
  NV: '32',
  NH: '33',
  NJ: '34',
  NM: '35',
  NY: '36',
  NC: '37',
  ND: '38',
  OH: '39',
  OK: '40',
  OR: '41',
  PA: '42',
  RI: '44',
  SC: '45',
  SD: '46',
  TN: '47',
  TX: '48',
  UT: '49',
  VT: '50',
  VA: '51',
  WA: '53',
  WV: '54',
  WI: '55',
  WY: '56',
  AS: '60',
  GU: '66',
  MP: '69',
  PR: '72',
  VI: '78',
};

/**
 * Valid US state/territory abbreviations accepted by OpenFEMA.
 *
 * Single source of truth for state-code validation across the state-scoped FEMA
 * tools (fema_search_disasters, fema_get_public_assistance, fema_get_housing_assistance,
 * fema_search_nfip). Covers the 50 states, DC, the five inhabited territories, and the
 * three Compact-of-Free-Association nations (FM, MH, PW) that OpenFEMA still lists.
 */
export const US_STATES = new Set([...Object.keys(STATE_FIPS), 'FM', 'MH', 'PW']);
