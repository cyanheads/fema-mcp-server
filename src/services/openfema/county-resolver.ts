/**
 * @fileoverview Whole-name, state-scoped lookup for NFIP's exact countyCode filter.
 * @module services/openfema/county-resolver
 */

import { COUNTY_CODES } from './name-vocabulary.js';

interface County {
  code: string;
  name: string;
}

// Remove existing combining runs before decomposition to avoid quadratic canonical reordering.
function key(state: string, name: string): string {
  return `${state}:${name
    .replace(/\p{M}/gu, '')
    .normalize('NFD')
    .replace(/[\s\p{M}]/gu, '')
    .toLowerCase()}`;
}

const counties = new Map<string, County[]>();
for (const [state, code, name, type] of COUNTY_CODES) {
  const county = { code, name: `${name} ${type}` };
  const aliases = [name, county.name, `${name} (${type})`];
  if (type === 'City and Borough')
    aliases.push(`${name} Borough`, `${name} (Borough)`, `${name} City and (Borough)`);
  for (const alias of aliases) {
    const id = key(state, alias);
    const matches = counties.get(id);
    if (!matches) counties.set(id, [county]);
    else if (!matches.some((match) => match.code === code)) matches.push(county);
  }
}

/** Return every distinct declaration code for the name in a validated, upper-case state. */
export function resolveCounty(state: string, name: string): readonly County[] {
  return counties.get(key(state, name)) ?? [];
}
