/**
 * @fileoverview Tool: fema_search_nfip — NFIP flood insurance claims (OpenFEMA `NfipClaims` v3),
 * paged inline by offset within a character budget, with DataCanvas spillover.
 * @module mcp-server/tools/definitions/fema-search-nfip
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  CanvasIdSchema,
  type ColumnSchema,
  type SpilloverSpillResult,
  spillover,
} from '@cyanheads/mcp-ts-core/canvas';
import { internalError, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline as literal } from '@cyanheads/mcp-ts-core/utils';
import {
  renderJson,
  renderLiteral,
  renderNotice,
  requiresJson,
} from '@/mcp-server/tools/literal-markdown.js';
import { getCanvas } from '@/services/canvas/canvas-accessor.js';
import { resolveCounty, suggestCounties } from '@/services/openfema/county-resolver.js';
import { escapeODataString, getOpenFemaService } from '@/services/openfema/openfema-service.js';
import type { RawNfipClaim } from '@/services/openfema/types.js';
import { STATE_FIPS, US_STATES } from '@/services/openfema/us-states.js';

/** Inline budget in characters of canvas-row JSON (~25k tokens) — the measure `spillover()` applies. */
const PREVIEW_CHARS = 100_000;
/** Cap on rows registered to canvas. */
const MAX_CANVAS_ROWS = 50_000;
/**
 * Rows per canvas page. OpenFEMA serves larger pages (`NfipClaims` answered `$top=50000` on
 * 2026-10-16); 5,000 keeps the drain of a dense ~50,000-row county-year to ~10 fetches, each
 * well inside transport timeouts, and fewer, larger fetches are gentler on the FEMA API than
 * many small ones.
 */
const PAGE_SIZE = 5000;
/** The fields the tool reads and carries through to inline and staged claims. */
const NFIP_SELECT =
  'state,countyCode,reportedZipCode,dateOfLoss,yearOfLoss,amountPaidOnBuildingClaim,amountPaidOnContentsClaim,buildingDamageAmount,contentsDamageAmount,ratedFloodZone,causeOfDamage,occupancyType,floodEvent';
/** A total order: `id` breaks date ties, so offset pages neither repeat nor skip a claim. */
const NFIP_ORDERBY = 'dateOfLoss desc,id';

/** State FIPS code → abbreviation, to name the state a 5-digit county code belongs to. */
const STATE_BY_FIPS = new Map(Object.entries(STATE_FIPS).map(([state, fips]) => [fips, state]));

/**
 * Empty-match guidance for a 5-digit county code whose state prefix disagrees with `state` —
 * NFIP holds a few such claims, so the code is still sent, and the mismatch is named only
 * when it matched nothing. Undefined when the prefix agrees or `state` has no FIPS code.
 */
function stateMismatchHint(countyCode: string, state: string): string | undefined {
  const fips = STATE_FIPS[state];
  const prefix = countyCode.slice(0, 2);
  if (!fips || prefix === fips) return;
  const owner = STATE_BY_FIPS.get(prefix);
  const lead = owner
    ? `county_code ${countyCode} belongs to ${owner} (state FIPS ${prefix}), but state is ${state} (FIPS ${fips}), and a claim must match both.`
    : `county_code ${countyCode} starts with ${prefix}, which is no state FIPS code; ${state} county codes start with ${fips}.`;
  return `${lead} Send the ${state} county code (${fips} followed by the 3-digit county FIPS, or the 3 digits alone)${owner ? `, or set state to ${owner}` : ''}.`;
}

/**
 * Explicit DuckDB schema for NFIP canvas tables. All fields are nullable to
 * prevent NOT NULL constraint failures during append: the sniff-based schema
 * inference marks a column NOT NULL when every row in the sniff window has a
 * non-null value — but NFIP data is sparse and later rows may omit fields
 * that happened to be present in the first N rows.
 */
const NFIP_CANVAS_SCHEMA: ColumnSchema[] = [
  { name: 'state', type: 'VARCHAR', nullable: true },
  { name: 'county_code', type: 'VARCHAR', nullable: true },
  { name: 'zip_code', type: 'VARCHAR', nullable: true },
  { name: 'date_of_loss', type: 'VARCHAR', nullable: true },
  { name: 'year_of_loss', type: 'INTEGER', nullable: true },
  { name: 'amount_paid_building', type: 'DOUBLE', nullable: true },
  { name: 'amount_paid_contents', type: 'DOUBLE', nullable: true },
  { name: 'building_damage_amount', type: 'DOUBLE', nullable: true },
  { name: 'contents_damage_amount', type: 'DOUBLE', nullable: true },
  { name: 'rated_flood_zone', type: 'VARCHAR', nullable: true },
  { name: 'cause_of_damage', type: 'VARCHAR', nullable: true },
  { name: 'occupancy_type', type: 'INTEGER', nullable: true },
  { name: 'flood_event', type: 'VARCHAR', nullable: true },
];

/**
 * A claim as staged on the canvas. Every field is explicitly null when absent so DuckDB
 * schema inference (based on the first N sniff rows) treats every column as nullable —
 * omitting a field would let a column come out NOT NULL when the sniff window happens to be
 * dense, and a later sparse row would then fail the constraint. A type alias, not an
 * interface, so it satisfies the `Row` record type `spillover()` accepts.
 */
type CanvasRow = {
  state: string | null;
  county_code: string | null;
  zip_code: string | null;
  date_of_loss: string | null;
  year_of_loss: number | null;
  amount_paid_building: number | null;
  amount_paid_contents: number | null;
  building_damage_amount: number | null;
  contents_damage_amount: number | null;
  rated_flood_zone: string | null;
  cause_of_damage: string | null;
  occupancy_type: number | null;
  flood_event: string | null;
};

/** One claim's actual escaped inline representation, shared by formatting and budget accounting. */
function renderClaim(c: { [K in keyof CanvasRow]?: CanvasRow[K] | undefined }): string {
  const parts: string[] = [];
  if (c.state) parts.push(`State: ${literal(c.state)}`);
  if (c.county_code) parts.push(`County: ${literal(c.county_code)}`);
  if (c.zip_code) parts.push(`ZIP: ${literal(c.zip_code)}`);
  if (c.date_of_loss) parts.push(`Loss: ${literal(c.date_of_loss)}`);
  if (c.year_of_loss != null) parts.push(`Year: ${c.year_of_loss}`);
  if (c.flood_event != null) parts.push(`Event: ${literal(c.flood_event)}`);
  if (c.rated_flood_zone) parts.push(`Zone: ${literal(c.rated_flood_zone)}`);
  if (c.cause_of_damage) parts.push(`Cause: ${literal(c.cause_of_damage)}`);
  if (c.occupancy_type) parts.push(`Occupancy: ${c.occupancy_type}`);
  if (c.amount_paid_building != null)
    parts.push(`Bldg Paid: $${c.amount_paid_building.toLocaleString()}`);
  if (c.amount_paid_contents != null)
    parts.push(`Contents Paid: $${c.amount_paid_contents.toLocaleString()}`);
  if (c.building_damage_amount != null)
    parts.push(`Bldg Damage: $${c.building_damage_amount.toLocaleString()}`);
  if (c.contents_damage_amount != null)
    parts.push(`Contents Damage: $${c.contents_damage_amount.toLocaleString()}`);
  return parts.join(' | ');
}

/** Keep the canvas JSON budget and also charge any larger escaped output representation. */
function withinRenderedBudget(rows: CanvasRow[]): CanvasRow[] {
  let chars = 0;
  let fit = 0;
  for (const row of rows) {
    const claim = toOutputRow(row);
    const rendered = requiresJson(row) ? JSON.stringify(claim).length : renderClaim(claim).length;
    chars += Math.max(JSON.stringify(row).length, rendered);
    if (chars > PREVIEW_CHARS) break;
    fit++;
  }
  // A single oversized row stays whole so continuation always advances.
  return rows.slice(0, Math.max(fit, 1));
}

/** Map a raw API row to a canvas row (all fields explicitly null when absent). */
function toCanvasRow(r: RawNfipClaim): CanvasRow {
  return {
    state: r.state ?? null,
    county_code: r.countyCode ?? null,
    zip_code: r.reportedZipCode ?? null,
    date_of_loss: r.dateOfLoss ?? null,
    year_of_loss: r.yearOfLoss ?? null,
    amount_paid_building: r.amountPaidOnBuildingClaim ?? null,
    amount_paid_contents: r.amountPaidOnContentsClaim ?? null,
    building_damage_amount: r.buildingDamageAmount ?? null,
    contents_damage_amount: r.contentsDamageAmount ?? null,
    rated_flood_zone: r.ratedFloodZone ?? null,
    cause_of_damage: r.causeOfDamage ?? null,
    occupancy_type: r.occupancyType ?? null,
    flood_event: r.floodEvent ?? null,
  };
}

/** Convert canvas rows (null fields) to the output schema shape (absent fields). */
function toOutputRow(r: CanvasRow) {
  return {
    ...(r.state != null ? { state: r.state } : {}),
    ...(r.county_code != null ? { county_code: r.county_code } : {}),
    ...(r.zip_code != null ? { zip_code: r.zip_code } : {}),
    ...(r.date_of_loss != null ? { date_of_loss: r.date_of_loss } : {}),
    ...(r.year_of_loss != null ? { year_of_loss: r.year_of_loss } : {}),
    ...(r.amount_paid_building != null ? { amount_paid_building: r.amount_paid_building } : {}),
    ...(r.amount_paid_contents != null ? { amount_paid_contents: r.amount_paid_contents } : {}),
    ...(r.building_damage_amount != null
      ? { building_damage_amount: r.building_damage_amount }
      : {}),
    ...(r.contents_damage_amount != null
      ? { contents_damage_amount: r.contents_damage_amount }
      : {}),
    ...(r.rated_flood_zone != null ? { rated_flood_zone: r.rated_flood_zone } : {}),
    ...(r.cause_of_damage != null ? { cause_of_damage: r.cause_of_damage } : {}),
    ...(r.occupancy_type != null ? { occupancy_type: r.occupancy_type } : {}),
    ...(r.flood_event != null ? { flood_event: r.flood_event } : {}),
  };
}

/**
 * The leading rows whose canvas-row JSON fits the inline budget — the same per-row
 * `JSON.stringify` measure and cut-off `spillover()` applies to its preview — or the first
 * row alone when it is over the budget, so a page always advances.
 */
function withinBudget(rows: CanvasRow[]): CanvasRow[] {
  let chars = 0;
  let fit = 0;
  for (const row of rows) {
    chars += JSON.stringify(row).length;
    if (chars > PREVIEW_CHARS) break;
    fit++;
  }
  return rows.slice(0, Math.max(fit, 1));
}

/**
 * No canvas row serializes shorter than one of empty strings and single-digit numbers, so no
 * page larger than this can fit the budget. A full canvas page always overflows it.
 */
const MAX_BUDGET_ROWS = Math.floor(
  PREVIEW_CHARS /
    JSON.stringify(
      Object.fromEntries(
        NFIP_CANVAS_SCHEMA.map(({ name, type }) => [name, type === 'VARCHAR' ? '' : 0]),
      ),
    ).length,
);

export const femaSearchNfip = tool('fema_search_nfip', {
  title: 'Search NFIP Flood Insurance Claims',
  description:
    'Search National Flood Insurance Program (NFIP) claims data by state, county name or FIPS code, ZIP code, year range, and exact flood event name. ' +
    'Returns the matching claim count and claim records — amounts paid on building and contents, damage estimates, flood zones, cause and occupancy codes, and loss dates — newest loss first. ' +
    'state is required — the full NFIP dataset is 2.7 million rows; unfiltered access is prohibited. ' +
    'Page the inline claims with limit and offset; a page holds at most 100,000 characters of claims, and while claims remain past it, next_offset is the offset to continue from. ' +
    'When DataCanvas is enabled and the match exceeds that inline budget, ' +
    'a call at offset 0 stages the match (up to 50,000 claims) on a canvas: inspect the staged table with fema_dataframe_describe, ' +
    'then aggregate it with SQL via fema_dataframe_query.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  inputAliases: { zip: 'zip_code' },
  input: z.object({
    state: z
      .string()
      .length(2)
      .toUpperCase()
      .describe(
        'Two-letter US state code (required). NFIP dataset is 2.7M rows — state filter is mandatory.',
      ),
    county: z
      .string()
      .optional()
      .describe(
        'Whole county or county-equivalent name within state, ignoring case, accents, spacing, periods, apostrophes, dashes, and leading Saint/Sainte vs St/Ste. Include the type to distinguish Baltimore County from Baltimore city. Harris, Harris County and Harris (County) are equivalent in TX, and St. Croix, St. John, and St. Thomas match in VI with or without Island. Uses OpenFEMA declaration codes, including historical ones. Omit county_code when using a name.',
      ),
    county_code: z
      .string()
      .optional()
      .describe(
        'County FIPS code to narrow results within the state: the full 5-digit state+county code (e.g., 48201 for Harris County TX), or the 3-digit county part (e.g., 201), to which the server prepends the state FIPS. A shorter county part is zero-padded to 3 digits (1 → 001), and a 4-digit code is zero-padded to 5 (1001 → 01001), the form a numeric 01001 arrives in. Any other value is rejected before the search runs.',
      ),
    zip_code: z
      .string()
      .regex(/^\d{5}$/, 'ZIP code must be exactly 5 digits (e.g., 77002).')
      .optional()
      .describe('ZIP code to narrow results to a specific area (5-digit, e.g., 77002).'),
    year_from: z
      .number()
      .int()
      .min(1970)
      .max(2100)
      .optional()
      .describe('Start year of loss, inclusive (e.g., 2020). Not after year_to.'),
    year_to: z
      .number()
      .int()
      .min(1970)
      .max(2100)
      .optional()
      .describe('End year of loss, inclusive (e.g., 2023). Equal to year_from for a single year.'),
    flood_event: z
      .string()
      .min(1)
      .optional()
      .describe(
        'FEMA flood event name as stored, including spelling and case (e.g., Hurricane Harvey). Omit to include claims with and without an event name.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(1000)
      .describe(
        'Maximum claims to return inline (1–10000, default 1000). A page also stops at 100,000 characters of claims (roughly 330 claims); when either bound leaves matching claims out, next_offset names the offset to continue from. When DataCanvas is enabled and the match exceeds that character budget, a call at offset 0 stages the match on a canvas regardless of this value.',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Pagination offset into the matching claims, ordered newest date of loss first (default 0). Pass the previous page’s next_offset to continue. Only a call at offset 0 stages a match on a canvas; a later offset returns just its inline page. After a spill (spilled=true), read rows past the inline claims from the canvas table with fema_dataframe_query.',
      ),
    canvas_id: CanvasIdSchema.optional().describe(
      'Optional canvas ID from a prior call, to stage this match as another table on that canvas. Used only when the match is staged; omit it to stage on a fresh canvas. Pass the returned canvas_id to fema_dataframe_describe for the table columns, then to fema_dataframe_query for SQL.',
    ),
  }),
  output: z.object({
    claims: z
      .array(
        z
          .object({
            state: z
              .string()
              .optional()
              .describe('Two-letter state code. Absent when not in the record.'),
            county_code: z
              .string()
              .optional()
              .describe(
                '5-digit state+county FIPS code (e.g., 48201 for Harris County TX). Absent when not recorded.',
              ),
            zip_code: z
              .string()
              .optional()
              .describe('5-digit ZIP code of the insured property. Absent when not recorded.'),
            date_of_loss: z
              .string()
              .optional()
              .describe('ISO 8601 date the flood loss occurred. Absent when not recorded.'),
            year_of_loss: z
              .number()
              .optional()
              .describe('Calendar year the flood loss occurred. Absent when not recorded.'),
            flood_event: z
              .string()
              .optional()
              .describe('Flood event name as recorded by FEMA. Absent when unnamed.'),
            amount_paid_building: z
              .number()
              .optional()
              .describe(
                'NFIP claim payment for the building structure in USD; 0 when the claim paid nothing on the building. Absent when not recorded.',
              ),
            amount_paid_contents: z
              .number()
              .optional()
              .describe(
                'NFIP claim payment for contents (personal property) in USD; 0 when the claim paid nothing on contents. Absent when not recorded.',
              ),
            building_damage_amount: z
              .number()
              .optional()
              .describe(
                'Estimated total building damage in USD (may exceed paid amount). Absent when not assessed.',
              ),
            contents_damage_amount: z
              .number()
              .optional()
              .describe(
                'Estimated total contents damage in USD (may exceed paid amount). Absent when not assessed.',
              ),
            rated_flood_zone: z
              .string()
              .optional()
              .describe(
                'FEMA flood zone designation at the property (e.g., AE, X, VE). Absent when not recorded.',
              ),
            cause_of_damage: z
              .string()
              .optional()
              .describe(
                'OpenFEMA cause-of-damage code, as published: 0 other causes; 1 tidal water overflow; 2 stream, river, or lake overflow; 3 alluvial fan overflow; 4 accumulation of rainfall or snowmelt; 7 erosion-demolition; 8 erosion-removal; 9 earth movement, landslide, land subsidence, sinkholes, etc.; A closed basin lake; B expedited claim handling without site inspection; C expedited claim handling follow-up site inspection; D expedited claim handling by the Adjusting Process Pilot Program (remote adjustment). Other values pass through unchanged. Absent when not recorded.',
              ),
            occupancy_type: z
              .number()
              .optional()
              .describe(
                'NFIP occupancy type code, as published. Legacy codes: 1 single-family residence; 2 residential building with 2 to 4 units; 3 residential building with more than 4 units; 4 non-residential building; 6 non-residential business. Risk Rating 2.0 codes: 11 single-family residential building (except a mobile home or a single unit within a multi-unit building); 12 residential non-condo building with 2 to 4 units, insuring all units; 13 residential non-condo building with 5 or more units, insuring all units; 14 residential mobile or manufactured home; 15 residential condo association building; 16 single residential unit within a multi-unit building; 17 non-residential mobile or manufactured home; 18 non-residential building; 19 non-residential unit within a multi-unit building. Other values pass through unchanged. Absent when not recorded.',
              ),
          })
          .describe('A single NFIP flood insurance claim record.'),
      )
      .describe(
        'Claims from offset onward, newest date of loss first, bounded by limit and 100,000 characters of claims. When spilled=true, canvas_table holds the staged match.',
      ),
    total_count: z
      .number()
      .describe(
        'Claims matching the filters, as counted by OpenFEMA — before offset, limit, and the canvas row cap.',
      ),
    returned_count: z.number().describe('Number of claim records in claims.'),
    staged_count: z
      .number()
      .optional()
      .describe(
        'Claims staged on canvas_table: the whole match, or its first 50,000 when truncated=true. Present only when spilled=true.',
      ),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Canvas ID for the staged match. Pass to fema_dataframe_describe and fema_dataframe_query. Present only when spilled=true.',
      ),
    canvas_table: z
      .string()
      .optional()
      .describe(
        'DuckDB table on the canvas holding the staged claims. List its columns with fema_dataframe_describe, then reference it in fema_dataframe_query FROM clauses. Present only when spilled=true.',
      ),
    spilled: z
      .boolean()
      .describe(
        'True when the match exceeded the inline budget and was staged on DataCanvas: call fema_dataframe_describe, then fema_dataframe_query, with canvas_id. False when nothing was staged.',
      ),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when the 50,000-row canvas cap was reached: canvas_table holds staged_count of the total_count matching claims. Apply tighter filters (county_code, zip_code, year range) to stage the complete set.',
      ),
  }),
  enrichment: {
    resolved_county_code: z
      .string()
      .optional()
      .describe(
        'Five-digit OpenFEMA declaration code used for the county name, even when no claims match. Absent for numeric filters.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Zero-match, paging, and canvas guidance, composed with county-coverage disclosure. The count of claims without county codes, when available, covers the selected state, years, and event and does not identify any county or ZIP.',
      ),
    next_offset: z
      .number()
      .optional()
      .describe(
        'Offset of the next inline page: offset plus returned_count. Present only while matching claims remain past this page, after a spill too; pass it as offset to continue.',
      ),
  },
  enrichmentTrailer: {
    resolved_county_code: { label: 'Resolved county code' },
    notice: { render: renderNotice },
    next_offset: { label: 'Next offset' },
  },
  errors: [
    {
      reason: 'retry_deadline_exceeded',
      thrownBy: 'service',
      code: JsonRpcErrorCode.Timeout,
      when: 'OpenFEMA did not complete a claims read within the retry deadline.',
      recovery:
        'Retry shortly or narrow the search by ZIP (zip_code) or loss years (year_from and year_to).',
      retryable: true,
    },
    {
      reason: 'invalid_state',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The state parameter is not a valid 2-letter US state/territory code.',
      recovery:
        'Provide a valid 2-letter US state code such as TX, CA, FL, or PR. Check the full list at FEMA.gov.',
    },
    {
      reason: 'conflicting_county_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both county and county_code are nonblank.',
      recovery:
        'Send either county by name or county_code by FIPS, leaving the other blank or omitted.',
    },
    {
      reason: 'unknown_county',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The county name or type does not match a county-level designation in the selected state.',
      recovery:
        'Check state and the full county name, or replace county with a five-digit county_code.',
    },
    {
      reason: 'ambiguous_county',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The county name matches several codes in the selected state.',
      recovery:
        'Include the county type or replace county with one of the listed county_code values.',
    },
    {
      reason: 'invalid_county_code',
      code: JsonRpcErrorCode.ValidationError,
      when: 'county_code is not 1–5 digits, or is a 1–3-digit county part for a state with no FIPS code (FM, MH, PW).',
      recovery:
        'Send county_code as the 3-digit county FIPS (e.g., 201 for Harris County TX) or the full 5-digit state+county FIPS (e.g., 48201), or omit it.',
    },
    {
      reason: 'invalid_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'year_from is later than year_to, so no claim could match.',
      recovery:
        'Swap year_from and year_to so year_from is the earlier year; equal years select a single year.',
    },
  ],

  async handler(input, ctx) {
    if (input.state && !US_STATES.has(input.state)) {
      throw ctx.fail('invalid_state', `"${input.state}" is not a valid US state/territory code.`, {
        ...ctx.recoveryFor('invalid_state'),
      });
    }
    if (input.year_from != null && input.year_to != null && input.year_from > input.year_to) {
      throw ctx.fail(
        'invalid_range',
        `year_from ${input.year_from} is after year_to ${input.year_to}, so no claim can match.`,
      );
    }

    /**
     * NFIP stores countyCode as the 5-digit state+county FIPS, so every other form matches
     * nothing. A 1–3-digit county part takes the state's FIPS prefix; a 4-digit code is a
     * 5-digit one that lost its leading zero (a numeric 01001 arrives as "1001").
     */
    const countyInput = input.county_code?.trim() ?? '';
    const countyName = input.county?.trim();
    const countyField = countyName ? 'county' : 'county_code';
    let countyCode: string | undefined;
    if (countyName) {
      if (countyInput)
        throw ctx.fail(
          'conflicting_county_filters',
          'Only one of county and county_code can be specified.',
        );
      const matches = resolveCounty(input.state, countyName);
      const [match] = matches;
      if (!match) {
        const suggestions = suggestCounties(input.state, countyName);
        const closeMatches =
          suggestions.length > 0
            ? ` Close matches: ${suggestions.map(({ name, code }) => `${name} (${code})`).join(', ')}.`
            : '';
        throw ctx.fail(
          'unknown_county',
          `No matching county-level name in the OpenFEMA declaration snapshot for ${input.state}.${closeMatches}`,
        );
      }
      if (matches.length > 1) {
        const choices = matches.map(({ name, code }) => `${name} (${code})`).join(', ');
        throw ctx.fail(
          'ambiguous_county',
          `Multiple county codes match in ${input.state}: ${choices}.`,
        );
      }
      countyCode = match.code;
      ctx.enrich({ resolved_county_code: countyCode });
    } else if (countyInput) {
      if (!/^\d{1,5}$/.test(countyInput)) {
        throw ctx.fail(
          'invalid_county_code',
          `county_code "${countyInput}" is not a county FIPS code: send the 3-digit county part or the 5-digit state+county code.`,
        );
      }
      if (countyInput.length <= 3) {
        const stateFips = STATE_FIPS[input.state];
        if (!stateFips) {
          throw ctx.fail(
            'invalid_county_code',
            `${input.state} has no state FIPS code to prefix county_code "${countyInput}" with: send the full 5-digit state+county code.`,
            {
              recovery: {
                hint: `${input.state} has no state FIPS code to complete a county part with, so send county_code as the full 5-digit state+county FIPS code, or omit it.`,
              },
            },
          );
        }
        countyCode = stateFips + countyInput.padStart(3, '0');
      } else {
        countyCode = countyInput.padStart(5, '0');
      }
    }

    const filterParts: string[] = [`state eq '${escapeODataString(input.state)}'`];
    if (countyCode) filterParts.push(`countyCode eq '${countyCode}'`);
    if (input.zip_code?.trim()) {
      filterParts.push(`reportedZipCode eq '${escapeODataString(input.zip_code)}'`);
    }
    if (input.year_from != null) {
      filterParts.push(`yearOfLoss ge ${input.year_from}`);
    }
    if (input.year_to != null) {
      filterParts.push(`yearOfLoss le ${input.year_to}`);
    }
    const eventFilter =
      input.flood_event === undefined
        ? undefined
        : `floodEvent eq '${escapeODataString(input.flood_event)}'`;
    if (eventFilter) filterParts.push(eventFilter);

    const svc = getOpenFemaService();
    const query = { filter: filterParts.join(' and '), select: NFIP_SELECT, orderby: NFIP_ORDERBY };
    const { limit, offset } = input;
    // Only a call at offset 0 can stage: a later offset is a page of a match the caller already
    // has, so answering it with a fresh drain and canvas would re-stage the match on every page.
    const canvas = offset === 0 ? getCanvas() : undefined;

    // Snapshot coverage at primary readiness, before any canvas acquisition or drain.
    const auxiliary = new AbortController();
    let missingCountyCount: number | undefined;
    const fatal = Promise.withResolvers<never>();
    const primaryAbort = new AbortController();
    // Start the primary first; the auxiliary still runs concurrently with its HTTP read.
    const primary = svc
      .fetchNfipClaims(
        canvas
          ? { ...query, top: PAGE_SIZE, skip: 0 }
          : { ...query, top: Math.min(limit, MAX_BUDGET_ROWS), skip: offset },
        ctx,
        primaryAbort.signal,
      )
      .then((first) => {
        const count = missingCountyCount;
        auxiliary.abort();
        return { first, count };
      });
    if (countyCode) {
      const coverageFilter = [`state eq '${escapeODataString(input.state)}'`, 'countyCode eq null'];
      if (input.year_from != null) coverageFilter.push(`yearOfLoss ge ${input.year_from}`);
      if (input.year_to != null) coverageFilter.push(`yearOfLoss le ${input.year_to}`);
      if (eventFilter) coverageFilter.push(eventFilter);
      void svc.countNfipMissingCounty(coverageFilter.join(' and '), ctx, auxiliary.signal).then(
        (count) => {
          missingCountyCount = count;
        },
        (error: unknown) => {
          // Only operational service failures are best effort; programmer faults still fail.
          if (!(error instanceof McpError) || error.code === JsonRpcErrorCode.InternalError)
            fatal.reject(error);
        },
      );
    }

    const { first, count: coverageCount } = await Promise.race([primary, fatal.promise]).finally(
      () => {
        auxiliary.abort();
        primaryAbort.abort();
      },
    );
    ctx.signal.throwIfAborted();
    const eventScope =
      input.flood_event === undefined ? '' : ` for flood event "${input.flood_event}"`;
    const coverageScope = `${input.state} (${input.year_from != null && input.year_to != null ? `${input.year_from}–${input.year_to}` : input.year_from != null ? `from ${input.year_from}` : input.year_to != null ? `through ${input.year_to}` : 'all years'})${eventScope}`;
    const coverage =
      !countyCode || coverageCount === 0
        ? ''
        : coverageCount === undefined
          ? `Missing-county coverage for ${coverageScope} was not checked; claims without countyCode cannot match ${countyField}.`
          : `${coverageCount.toLocaleString('en-US')} claims in ${coverageScope} have no countyCode and cannot match ${countyField}. This ${eventFilter ? 'state/year/event' : 'state/year'} count does not identify their county or ZIP. Remove ${countyField} to include them, optionally searching known ZIPs; ZIP results are not guaranteed complete or equivalent to the county.`;
    const notice = (message: string) =>
      ctx.enrich.notice([message, coverage].filter(Boolean).join(' '));
    const total = first.count;
    if (total === 0) {
      const mismatch = countyCode && stateMismatchHint(countyCode, input.state);
      const filters = [
        countyCode && countyField,
        input.zip_code?.trim() && 'zip_code',
        (input.year_from != null || input.year_to != null) && 'year range',
      ].filter(Boolean);
      notice(
        `No NFIP claims matched the filters for ${input.state}${eventScope}. ` +
          (eventFilter
            ? 'The event name must match FEMA’s spelling and case exactly. Remove flood_event and search a relevant year range at offset 0. If the match stays inline, page with next_offset to inspect flood_event; if it stages, use GROUP BY flood_event in fema_dataframe_query to inspect names in the staged rows.'
            : filters.length > 0
              ? `Broaden the search by removing or widening ${filters.join(', ')}.`
              : 'Try a different state or search again later.') +
          (mismatch ? ` ${mismatch}` : ''),
      );
      return { claims: [], total_count: 0, returned_count: 0, spilled: false };
    }
    if (offset >= total) {
      notice(
        `Offset ${offset} is past the end of the ${total} matching claims; the last valid offset is ${total - 1}.`,
      );
      return { claims: [], total_count: total, returned_count: 0, spilled: false };
    }

    const firstRows = first.rows.map(toCanvasRow);

    /** An unstaged page starting at `offset`; the notice names where to continue when claims were left out. */
    const inline = (candidateRows: CanvasRow[]) => {
      const rows = withinRenderedBudget(candidateRows);
      const next = offset + rows.length;
      if (next < total) {
        ctx.enrich({ next_offset: next });
        const budget =
          rows.length < limit ? ', the most that fit the 100,000-character inline budget' : '';
        notice(
          `Returned ${rows.length} of the ${total} matching claims from offset ${offset}${budget}; continue with offset ${next}.`,
        );
      } else if (coverage) notice('');
      ctx.log.info('NFIP claims returned inline', { total, offset, returned: rows.length });
      return {
        claims: rows.map(toOutputRow),
        total_count: total,
        returned_count: rows.length,
        spilled: false,
      };
    };

    if (!canvas) return inline(withinBudget(firstRows));

    const wholeMatch = firstRows.length < PAGE_SIZE || firstRows.length >= total;
    if (wholeMatch && withinBudget(firstRows).length === firstRows.length) {
      return inline(firstRows.slice(0, limit));
    }

    /** The match in order: the first page as fetched, then later pages up to the canvas row cap. */
    async function* drainMatch(): AsyncGenerator<CanvasRow> {
      yield* firstRows;
      let fetched = firstRows.length;
      let pageRows = firstRows.length;
      while (pageRows === PAGE_SIZE && fetched < Math.min(total, MAX_CANVAS_ROWS)) {
        // Pause between pages: rapid sequential requests draw 503 HTML responses from the FEMA API.
        await new Promise((resolve) => setTimeout(resolve, 500));
        const { rows } = await svc.fetchNfipClaims(
          { ...query, top: PAGE_SIZE, skip: fetched },
          ctx,
        );
        for (const r of rows) yield toCanvasRow(r);
        fetched += rows.length;
        pageRows = rows.length;
      }
    }

    // The first page proved the match overflows the budget; only now is a canvas needed.
    const instance = await canvas.acquire(input.canvas_id, ctx);
    let spill: SpilloverSpillResult<CanvasRow>;
    try {
      const result = await spillover({
        canvas: instance,
        source: drainMatch(),
        schema: NFIP_CANVAS_SCHEMA,
        previewChars: PREVIEW_CHARS,
        caps: { maxRows: MAX_CANVAS_ROWS },
        signal: ctx.signal,
      });
      if (!result.spilled) {
        throw internalError(
          'spillover() kept inline an NFIP match whose first page overflows the preview budget.',
        );
      }
      spill = result;
    } catch (error) {
      // A canvas minted by this call holds nothing the caller can reach; a caller's canvas
      // keeps its other tables (spillover() already removed the partial one).
      if (instance.isNew) {
        await canvas.drop(instance.canvasId, ctx).catch((dropError: unknown) =>
          ctx.log.warning('Could not drop the canvas minted for a failed NFIP spill', {
            canvasId: instance.canvasId,
            error: dropError instanceof Error ? dropError.message : String(dropError),
          }),
        );
      }
      throw error;
    }

    const { handle } = spill;
    const staged = handle.rowCount;
    // Tied to the cap, not to staged < total: a match OpenFEMA updates mid-drain can also differ.
    const truncated = staged === MAX_CANVAS_ROWS && total > staged;
    /**
     * The preview is a prefix of the first page, but spillover() leaves a first row over the
     * budget out of it; budgeting the first page keeps that row whole, so next_offset advances.
     */
    const claims = withinRenderedBudget(firstRows).slice(0, limit);
    // A spill happens at offset 0 only, and only for a match larger than its preview.
    if (claims.length < total) ctx.enrich({ next_offset: claims.length });
    const where = `table "${handle.tableName}" (canvas_id "${instance.canvasId}")`;
    notice(
      (truncated
        ? `Canvas ${where} holds the first ${staged} of the ${total} matching claims: the 50,000-row canvas cap was reached. Narrow ${countyField}, zip_code, or the year range to stage the whole match. `
        : `Staged ${staged} matching claims on canvas ${where}. `) +
        'List its columns with fema_dataframe_describe, then run SQL on it with fema_dataframe_query. ' +
        `The first ${claims.length} of them are inline here; read the rest from the canvas table.`,
    );
    ctx.log.info('NFIP claims spilled to canvas', {
      canvasId: instance.canvasId,
      tableName: handle.tableName,
      total,
      staged,
      truncated,
    });
    return {
      claims: claims.map(toOutputRow),
      total_count: total,
      returned_count: claims.length,
      staged_count: staged,
      canvas_id: instance.canvasId,
      canvas_table: handle.tableName,
      spilled: true,
      ...(truncated ? { truncated: true } : {}),
    };
  },

  format: (result) => {
    if (requiresJson(result)) return [{ type: 'text', text: renderJson(result) }];
    const lines: string[] = [];
    lines.push(
      `**${result.returned_count} of ${result.total_count} NFIP claims** | Spilled: ${result.spilled}`,
    );
    if (result.spilled) {
      lines.push(
        `**Canvas ID:** ${renderLiteral(result.canvas_id)} | **Table:** ${renderLiteral(result.canvas_table)} | **Staged rows:** ${result.staged_count}`,
      );
      lines.push(
        "List the table's columns with fema_dataframe_describe, then run SQL with fema_dataframe_query using this canvas_id.\n",
      );
    }
    if (result.truncated) {
      lines.push(
        `_Note: the 50,000-row canvas cap was reached — the table holds ${result.staged_count} of the ${result.total_count} matching claims._\n`,
      );
    }
    if (result.claims.length === 0) {
      lines.push(
        result.total_count === 0
          ? '_No NFIP claims matched the filters._'
          : '_This page is empty: the offset is past the end of the matching claims._',
      );
    }
    for (const c of result.claims) lines.push(renderClaim(c));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
