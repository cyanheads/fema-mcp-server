/**
 * @fileoverview FEMA National Flood Hazard Layer (NFHL) & U.S. Census Geocoder service.
 * Resolves a US street address or WGS84 coordinate pair to the mapped flood hazard zone,
 * FIRM panel, active LOMR revisions, and NFIP community within a single shared timeout budget.
 * @module services/nfhl/nfhl-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  rateLimited,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout, isRecord, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';

const CENSUS_GEOCODER_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const CENSUS_BENCHMARK = 'Public_AR_Current';
const MAX_ADDRESS_LENGTH = 100;
const MAX_AMBIGUOUS_CANDIDATES = 5;

const NFHL_IDENTIFY_URL =
  'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/identify';
/** Layer 0 (NFHL Availability) is omitted — it adds no output fields and duplicates rows. */
const NFHL_IDENTIFY_LAYERS = 'all:1,3,22,28';
const NFHL_EXTENT_DELTA_DEG = 0.001;
const NFHL_IMAGE_DISPLAY = '400,400,96';

const LAYER_LOMRS = 1;
const LAYER_FIRM_PANELS = 3;
const LAYER_POLITICAL_JURISDICTIONS = 22;
const LAYER_FLOOD_HAZARD_ZONES = 28;

const ACTIVE_LOMR_STATUS_LABELS = new Map<string, string>([
  ['effective', 'Effective'],
  ['revalidated', 'Revalidated'],
]);

/** Sentinel years FEMA uses in FIRM databases for unpopulated dates (8/8/8888, 9/9/9999). */
const SENTINEL_DATE_YEARS = new Set([8888, 9999]);
const MIN_EFFECTIVE_YEAR = 1900;

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface FloodZoneMapRevision {
  case_number: string;
  effective_date?: string;
  status?: string;
}

export interface FloodZoneResult {
  community_id?: string;
  community_name?: string;
  coordinates: Coordinates;
  depth?: number;
  firm_panel?: string;
  flood_zone?: string;
  in_sfha?: boolean;
  length_unit?: string;
  map_revisions?: FloodZoneMapRevision[];
  mapped: boolean;
  matched_address?: string;
  panel_effective_date?: string;
  static_bfe?: number;
  velocity?: number;
  velocity_unit?: string;
  vertical_datum?: string;
  zone_subtype?: string;
}

export type FloodZoneQuery = { address: string } | { latitude: number; longitude: number };

export interface GeocodeResult {
  coordinates: Coordinates;
  matchedAddress: string;
}

type RawAttributes = Record<string, unknown>;

interface IdentifyFeature {
  attributes: RawAttributes;
  layerId: number;
}

/** Detect HTML error or maintenance pages masquerading as JSON responses. */
function isHtmlResponse(text: string): boolean {
  return /^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text);
}

/** Return a trimmed string, dropping FEMA/ArcGIS sentinels ("Null", "NP", blank). */
function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'np') return;
  return trimmed;
}

/**
 * Parse a numeric NFHL attribute, dropping FEMA's exact `-9999` sentinel while preserving
 * legitimate negative elevations (e.g., below-sea-level BFEs) and zero.
 */
function parseNumericAttribute(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(cleanString(value));
  if (!Number.isFinite(parsed) || parsed === -9999) return;
  return parsed === 0 ? 0 : parsed;
}

/** Parse FEMA `SFHA_TF` (`T`/`F`) strictly; omit unknown or sentinel values. */
function parseSfhaFlag(value: unknown): boolean | undefined {
  const cleaned = cleanString(value)?.toUpperCase();
  if (cleaned === 'T') return true;
  if (cleaned === 'F') return false;
  return;
}

/** Validate a Gregorian calendar date and format as `YYYY-MM-DD`, dropping sentinel years. */
function formatCalendarDate(year: number, month: number, day: number): string | undefined {
  if (year < MIN_EFFECTIVE_YEAR || SENTINEL_DATE_YEARS.has(year)) return;
  if (month < 1 || month > 12 || day < 1 || day > 31) return;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Convert an epoch-millisecond timestamp to `YYYY-MM-DD`, dropping `-9999` and sentinel years. */
function formatEpochMs(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms === -9999) return;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return;
  return formatCalendarDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/**
 * Normalize an ArcGIS `EFF_DATE` (`M/D/YYYY`, ISO `YYYY-MM-DD`, or epoch milliseconds)
 * into `YYYY-MM-DD`, dropping sentinel values (`9/9/9999`, `8/8/8888`, `"Null"`, `"NP"`).
 */
function parseEffectiveDate(value: unknown): string | undefined {
  if (typeof value === 'number') return formatEpochMs(value);
  const cleaned = cleanString(value);
  if (cleaned === undefined) return;

  // Epoch-millisecond string (10–14 digits, optional leading minus)
  if (/^-?\d{10,14}$/.test(cleaned)) return formatEpochMs(Number(cleaned));

  // Strip optional trailing time portion (e.g. "5/2/2019 12:00:00 AM" or "2019-05-02T00:00:00Z")
  const dateToken = cleaned.split(/[\sT]/, 1)[0] ?? '';

  const slashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(dateToken);
  if (slashMatch) {
    const month = Number(slashMatch[1]);
    const day = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    return formatCalendarDate(year, month, day);
  }

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateToken);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    return formatCalendarDate(year, month, day);
  }

  return;
}

/** Format a decimal coordinate without scientific notation for ArcGIS query parameters. */
function formatCoordinate(value: number): string {
  const normalized = value === 0 ? 0 : value;
  if (Math.abs(normalized) < 1e-6 && normalized !== 0) {
    const fixed = normalized.toFixed(10).replace(/\.?0+$/, '');
    return fixed === '-0' ? '0' : fixed;
  }
  return String(normalized);
}

/** Validate and trim a street address against the U.S. Census Geocoder length limit. */
function validateAddress(address: string, ctx: Context): string {
  const trimmed = address.trim();
  if (trimmed.length === 0) {
    throw validationError('Address must not be empty.', {
      reason: 'missing_location',
      ...ctx.recoveryFor('missing_location'),
    });
  }
  if (trimmed.length > MAX_ADDRESS_LENGTH) {
    throw validationError(
      `Address exceeds the U.S. Census Geocoder limit of ${MAX_ADDRESS_LENGTH} characters (got ${trimmed.length}).`,
      { maxLength: MAX_ADDRESS_LENGTH, actualLength: trimmed.length },
    );
  }
  return trimmed;
}

/** Validate WGS84 coordinate bounds. */
function validateCoordinates(latitude: number, longitude: number): void {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw validationError(`Latitude ${latitude} is outside valid WGS84 bounds (-90 to 90).`);
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw validationError(`Longitude ${longitude} is outside valid WGS84 bounds (-180 to 180).`);
  }
}

/** Determine whether a Layer 3 FIRM panel row represents a printed panel. */
function isPrintedPanel(attrs: RawAttributes): boolean {
  const panelType = cleanString(attrs.PANEL_TYP)?.toLowerCase() ?? '';
  if (panelType.includes('not printed')) return false;
  if (panelType.includes('printed')) return true;
  return cleanString(attrs.PNP_REASON) === undefined;
}

/**
 * Filter joined layer rows to Layer 28's `DFIRM_ID`. When Layer 28 has a `DFIRM_ID` and no
 * row matches it, only sparse rows omitting `DFIRM_ID` fall back — rows explicitly belonging
 * to a different `DFIRM_ID` study are never cross-joined.
 */
function filterByDfirmId(rows: RawAttributes[], dfirmId: string | undefined): RawAttributes[] {
  if (!dfirmId) return rows;
  const exact = rows.filter((attrs) => cleanString(attrs.DFIRM_ID) === dfirmId);
  if (exact.length > 0) return exact;
  return rows.filter((attrs) => cleanString(attrs.DFIRM_ID) === undefined);
}

/** Select the authoritative Layer 28 flood hazard row when a point intersects polygons. */
function selectZoneRow(
  zoneRows: RawAttributes[],
  panelRows: RawAttributes[],
): RawAttributes | undefined {
  const usable = zoneRows.filter((attrs) => {
    const zone = cleanString(attrs.FLD_ZONE);
    return zone !== undefined && zone.toUpperCase() !== 'AREA NOT INCLUDED';
  });
  if (usable.length <= 1) return usable[0];

  const printedDfirmIds = new Set<string>();
  for (const panel of panelRows) {
    if (!isPrintedPanel(panel)) continue;
    const id = cleanString(panel.DFIRM_ID);
    if (id) printedDfirmIds.add(id);
  }
  const matched = usable.find((attrs) => {
    const id = cleanString(attrs.DFIRM_ID);
    return id !== undefined && printedDfirmIds.has(id);
  });
  return matched ?? usable[0];
}

/** Select the best Layer 3 FIRM panel for the matched study, preferring printed panels. */
function selectPanel(
  panelRows: RawAttributes[],
  dfirmId: string | undefined,
): { firm_panel?: string; panel_effective_date?: string } {
  const scoped = filterByDfirmId(panelRows, dfirmId);
  let best:
    | {
        effectiveDate: string | undefined;
        firmPanel: string | undefined;
        printed: boolean;
      }
    | undefined;

  for (const attrs of scoped) {
    const firmPanel = cleanString(attrs.FIRM_PAN);
    const effectiveDate = parseEffectiveDate(attrs.EFF_DATE);
    if (firmPanel === undefined && effectiveDate === undefined) continue;
    const candidate = {
      firmPanel,
      effectiveDate,
      printed: isPrintedPanel(attrs),
    };
    if (!best) {
      best = candidate;
      continue;
    }
    const candidateHasPanel = candidate.firmPanel !== undefined;
    const bestHasPanel = best.firmPanel !== undefined;
    if (candidateHasPanel !== bestHasPanel) {
      if (candidateHasPanel) best = candidate;
      continue;
    }
    if (candidate.printed !== best.printed) {
      if (candidate.printed) best = candidate;
      continue;
    }
    if (
      candidate.effectiveDate &&
      (!best.effectiveDate || candidate.effectiveDate > best.effectiveDate)
    ) {
      best = candidate;
    }
  }

  if (!best) return {};
  return {
    ...(best.firmPanel !== undefined ? { firm_panel: best.firmPanel } : {}),
    ...(best.effectiveDate !== undefined ? { panel_effective_date: best.effectiveDate } : {}),
  };
}

/** Extract active (`Effective` or `Revalidated`) LOMRs for the matched study, deduplicated by case number. */
function extractMapRevisions(
  lomrRows: RawAttributes[],
  dfirmId: string | undefined,
): FloodZoneMapRevision[] {
  const scoped = filterByDfirmId(lomrRows, dfirmId);
  const byCase = new Map<string, FloodZoneMapRevision>();

  for (const attrs of scoped) {
    const rawStatus = cleanString(attrs.STATUS);
    if (!rawStatus) continue;
    const normalizedStatus = ACTIVE_LOMR_STATUS_LABELS.get(rawStatus.toLowerCase());
    if (!normalizedStatus) continue;

    const caseNumber = cleanString(attrs.CASE_NO);
    if (!caseNumber) continue;
    const effectiveDate = parseEffectiveDate(attrs.EFF_DATE);

    const existing = byCase.get(caseNumber);
    if (!existing) {
      byCase.set(caseNumber, {
        case_number: caseNumber,
        ...(effectiveDate !== undefined ? { effective_date: effectiveDate } : {}),
        status: normalizedStatus,
      });
    } else if (!existing.effective_date && effectiveDate !== undefined) {
      existing.effective_date = effectiveDate;
    }
  }

  return [...byCase.values()];
}

/** Combine non-sentinel `POL_NAME1`/`POL_NAME2`/`POL_NAME3` fields without duplicating equal segments. */
function joinCommunityName(attrs: RawAttributes): string | undefined {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const raw of [attrs.POL_NAME1, attrs.POL_NAME2, attrs.POL_NAME3]) {
    const cleaned = cleanString(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(cleaned);
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/** Select the Layer 22 NFIP political jurisdiction for the matched study, excluding `ANI_TF = 'T'`. */
function selectCommunity(
  jurisdictionRows: RawAttributes[],
  dfirmId: string | undefined,
): { community_id?: string; community_name?: string } {
  const included = jurisdictionRows.filter(
    (attrs) => cleanString(attrs.ANI_TF)?.toUpperCase() !== 'T',
  );
  const scoped = filterByDfirmId(included, dfirmId);

  let best: { communityId?: string; communityName?: string; score: number } | undefined;
  for (const attrs of scoped) {
    const communityId = cleanString(attrs.CID);
    const communityName = joinCommunityName(attrs);
    if (communityId === undefined && communityName === undefined) continue;
    const score = (communityId !== undefined ? 2 : 0) + (communityName !== undefined ? 1 : 0);
    if (!best || score > best.score) {
      best = {
        ...(communityId !== undefined ? { communityId } : {}),
        ...(communityName !== undefined ? { communityName } : {}),
        score,
      };
    }
  }

  if (!best) return {};
  return {
    ...(best.communityId !== undefined ? { community_id: best.communityId } : {}),
    ...(best.communityName !== undefined ? { community_name: best.communityName } : {}),
  };
}

/** Classify an ArcGIS HTTP 200 `{ error }` envelope into a retryable or fail-fast `McpError`. */
function classifyArcGisError(rawError: unknown): McpError {
  const errObj = isRecord(rawError) ? rawError : undefined;
  const code = typeof errObj?.code === 'number' ? errObj.code : undefined;
  const rawMessage = typeof errObj?.message === 'string' ? errObj.message.trim() : undefined;
  const suffix = rawMessage ? `: ${rawMessage}` : '.';
  const codeLabel = code !== undefined ? ` (code ${code})` : '';
  const data = code !== undefined ? { arcgisCode: code } : undefined;

  if (code === 429) {
    return rateLimited(`FEMA NFHL rate-limited the request${codeLabel}${suffix}`, data);
  }
  if (code === 408 || code === 504) {
    return timeout(`FEMA NFHL reported a timeout${codeLabel}${suffix}`, data);
  }
  if (code !== undefined && code >= 400 && code < 500 && code !== 425) {
    return serviceUnavailable(`FEMA NFHL rejected the identify request${codeLabel}${suffix}`, {
      ...data,
      retryable: false,
    });
  }
  return serviceUnavailable(`FEMA NFHL returned an upstream error${codeLabel}${suffix}`, data);
}

/** Parse and normalize a validated NFHL `identify` feature array into a `FloodZoneResult`. */
function normalizeIdentifyResults(
  features: IdentifyFeature[],
  latitude: number,
  longitude: number,
): FloodZoneResult {
  const coordinates: Coordinates = { latitude, longitude };
  const lomrRows: RawAttributes[] = [];
  const panelRows: RawAttributes[] = [];
  const jurisdictionRows: RawAttributes[] = [];
  const zoneRows: RawAttributes[] = [];

  for (const feature of features) {
    switch (feature.layerId) {
      case LAYER_LOMRS:
        lomrRows.push(feature.attributes);
        break;
      case LAYER_FIRM_PANELS:
        panelRows.push(feature.attributes);
        break;
      case LAYER_POLITICAL_JURISDICTIONS:
        jurisdictionRows.push(feature.attributes);
        break;
      case LAYER_FLOOD_HAZARD_ZONES:
        zoneRows.push(feature.attributes);
        break;
      default:
        break;
    }
  }

  const zoneRow = selectZoneRow(zoneRows, panelRows);
  const floodZone = zoneRow ? cleanString(zoneRow.FLD_ZONE) : undefined;
  if (!zoneRow || floodZone === undefined) {
    return { mapped: false, coordinates };
  }

  const dfirmId = cleanString(zoneRow.DFIRM_ID);
  const zoneSubtype = cleanString(zoneRow.ZONE_SUBTY);
  const inSfha = parseSfhaFlag(zoneRow.SFHA_TF);
  const staticBfe = parseNumericAttribute(zoneRow.STATIC_BFE);
  const depth = parseNumericAttribute(zoneRow.DEPTH);
  const velocity = parseNumericAttribute(zoneRow.VELOCITY);

  // Omit units and vertical datum whenever their parent numeric measurement is absent.
  const verticalDatum = staticBfe !== undefined ? cleanString(zoneRow.V_DATUM) : undefined;
  const lengthUnit =
    staticBfe !== undefined || depth !== undefined ? cleanString(zoneRow.LEN_UNIT) : undefined;
  const velocityUnit = velocity !== undefined ? cleanString(zoneRow.VEL_UNIT) : undefined;

  const panel = selectPanel(panelRows, dfirmId);
  const mapRevisions = extractMapRevisions(lomrRows, dfirmId);
  const community = selectCommunity(jurisdictionRows, dfirmId);

  return {
    mapped: true,
    coordinates,
    flood_zone: floodZone,
    ...(zoneSubtype !== undefined ? { zone_subtype: zoneSubtype } : {}),
    ...(inSfha !== undefined ? { in_sfha: inSfha } : {}),
    ...(staticBfe !== undefined ? { static_bfe: staticBfe } : {}),
    ...(verticalDatum !== undefined ? { vertical_datum: verticalDatum } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(lengthUnit !== undefined ? { length_unit: lengthUnit } : {}),
    ...(velocity !== undefined ? { velocity } : {}),
    ...(velocityUnit !== undefined ? { velocity_unit: velocityUnit } : {}),
    ...panel,
    ...(mapRevisions.length > 0 ? { map_revisions: mapRevisions } : {}),
    ...community,
  };
}

/** Build the FEMA NFHL ArcGIS `identify` URL for a WGS84 point. */
function buildIdentifyUrl(latitude: number, longitude: number): string {
  const minLon = Math.max(-180, longitude - NFHL_EXTENT_DELTA_DEG);
  const maxLon = Math.min(180, longitude + NFHL_EXTENT_DELTA_DEG);
  const minLat = Math.max(-90, latitude - NFHL_EXTENT_DELTA_DEG);
  const maxLat = Math.min(90, latitude + NFHL_EXTENT_DELTA_DEG);

  const url = new URL(NFHL_IDENTIFY_URL);
  url.searchParams.set('geometry', `${formatCoordinate(longitude)},${formatCoordinate(latitude)}`);
  url.searchParams.set('geometryType', 'esriGeometryPoint');
  url.searchParams.set('sr', '4326');
  url.searchParams.set('layers', NFHL_IDENTIFY_LAYERS);
  url.searchParams.set('tolerance', '0');
  url.searchParams.set(
    'mapExtent',
    `${formatCoordinate(minLon)},${formatCoordinate(minLat)},${formatCoordinate(maxLon)},${formatCoordinate(maxLat)}`,
  );
  url.searchParams.set('imageDisplay', NFHL_IMAGE_DISPLAY);
  url.searchParams.set('returnGeometry', 'false');
  url.searchParams.set('f', 'json');
  return url.toString();
}

/** Build the U.S. Census Geocoder `onelineaddress` URL for a trimmed address string. */
function buildGeocodeUrl(address: string): string {
  const url = new URL(CENSUS_GEOCODER_URL);
  url.searchParams.set('address', address);
  url.searchParams.set('benchmark', CENSUS_BENCHMARK);
  url.searchParams.set('format', 'json');
  return url.toString();
}

export class NfhlService {
  private readonly timeoutMs: number;

  constructor(_config?: AppConfig) {
    this.timeoutMs = getServerConfig().requestTimeoutMs;
  }

  /**
   * Look up the NFHL flood zone for a US street address or WGS84 coordinates.
   * Shares a single wall-clock deadline (`FEMA_REQUEST_TIMEOUT_MS`) across geocoding,
   * retries, backoff, and the NFHL `identify` request.
   */
  async lookupFloodZone(query: FloodZoneQuery, ctx: Context): Promise<FloodZoneResult> {
    ctx.signal.throwIfAborted();
    const startedAt = Date.now();
    const totalBudgetMs = this.timeoutMs;

    if ('address' in query) {
      const trimmed = validateAddress(query.address, ctx);

      const geocoded = await this.geocodeWithBudget(trimmed, ctx, startedAt, totalBudgetMs);
      ctx.signal.throwIfAborted();

      const elapsedMs = Date.now() - startedAt;
      const remainingMs = totalBudgetMs - elapsedMs;
      if (remainingMs <= 0) {
        throw timeout('The FEMA NFHL lookup timed out.', {
          reason: 'retry_deadline_exceeded',
          deadlineMs: totalBudgetMs,
          elapsedMs,
          retryAttempts: 0,
          retryable: true,
          operation: 'FEMA NFHL',
          ...ctx.recoveryFor('retry_deadline_exceeded'),
        });
      }

      const identified = await this.identifyWithBudget(
        geocoded.coordinates.latitude,
        geocoded.coordinates.longitude,
        ctx,
        startedAt,
        totalBudgetMs,
        remainingMs,
      );
      return {
        ...identified,
        matched_address: geocoded.matchedAddress,
      };
    }

    validateCoordinates(query.latitude, query.longitude);
    return this.identifyWithBudget(
      query.latitude,
      query.longitude,
      ctx,
      startedAt,
      totalBudgetMs,
      totalBudgetMs,
    );
  }

  /** Geocode a US street address via the U.S. Census Geocoder `onelineaddress` endpoint. */
  async geocodeAddress(address: string, ctx: Context): Promise<GeocodeResult> {
    ctx.signal.throwIfAborted();
    const trimmed = validateAddress(address, ctx);
    const startedAt = Date.now();
    return await this.geocodeWithBudget(trimmed, ctx, startedAt, this.timeoutMs);
  }

  /** Query FEMA NFHL `identify` for a single WGS84 point. */
  async identifyPoint(latitude: number, longitude: number, ctx: Context): Promise<FloodZoneResult> {
    ctx.signal.throwIfAborted();
    validateCoordinates(latitude, longitude);
    const startedAt = Date.now();
    return await this.identifyWithBudget(
      latitude,
      longitude,
      ctx,
      startedAt,
      this.timeoutMs,
      this.timeoutMs,
    );
  }

  /** Run a retrying upstream operation bounded by `deadlineMs` within the shared request budget. */
  private runWithBudget<T>(
    serviceName: 'Census Geocoder' | 'FEMA NFHL',
    fn: (attempt: { readonly remainingMs: number; readonly signal: AbortSignal }) => Promise<T>,
    ctx: Context,
    startedAt: number,
    totalBudgetMs: number,
    deadlineMs: number,
  ): Promise<T> {
    return withRetry(fn, {
      operation: serviceName,
      context: ctx,
      baseDelayMs: 1000,
      signal: ctx.signal,
      deadlineMs,
    }).catch((error: unknown) => {
      // Caller cancellation always outranks timeout or retry classification and preserves its reason.
      ctx.signal.throwIfAborted();
      if (!(error instanceof McpError) || error.code !== JsonRpcErrorCode.Timeout) {
        throw error;
      }
      const isDeadline = error.data?.reason === 'retry_deadline_exceeded';
      throw timeout(
        `The ${serviceName} lookup timed out.`,
        {
          ...error.data,
          ...(error.data?.operation !== undefined && { operation: serviceName }),
          ...(isDeadline && {
            deadlineMs: totalBudgetMs,
            elapsedMs: Date.now() - startedAt,
            retryable: true,
          }),
          ...ctx.recoveryFor('retry_deadline_exceeded'),
        },
        { cause: error },
      );
    });
  }

  private geocodeWithBudget(
    address: string,
    ctx: Context,
    startedAt: number,
    totalBudgetMs: number,
  ): Promise<GeocodeResult> {
    const url = buildGeocodeUrl(address);
    return this.runWithBudget(
      'Census Geocoder',
      async ({ signal, remainingMs }) => {
        const response = await fetchWithTimeout(
          url,
          Math.max(1, Math.min(this.timeoutMs, remainingMs)),
          ctx,
          { signal },
        );
        const text = await response.text();
        if (
          response.headers.get('content-type')?.toLowerCase().includes('html') ||
          isHtmlResponse(text)
        ) {
          throw serviceUnavailable('Census Geocoder returned an HTML page instead of JSON.');
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch (error) {
          throw serviceUnavailable('Census Geocoder returned a non-JSON response.', undefined, {
            cause: error,
          });
        }

        const resultObj = isRecord(parsed) && isRecord(parsed.result) ? parsed.result : undefined;
        const rawMatches = resultObj?.addressMatches;
        if (!Array.isArray(rawMatches)) {
          throw serviceUnavailable(
            'Census Geocoder returned an unexpected response without an addressMatches array.',
            { retryable: false },
          );
        }

        if (rawMatches.length === 0) {
          throw notFound(`Census Geocoder found no match for "${address}".`, {
            reason: 'address_not_found',
            ...ctx.recoveryFor('address_not_found'),
          });
        }

        const distinct: GeocodeResult[] = [];
        const seenExact = new Set<string>();
        for (const item of rawMatches) {
          if (!isRecord(item)) {
            throw serviceUnavailable('Census Geocoder returned a malformed address match entry.', {
              retryable: false,
            });
          }
          const matchedAddress =
            typeof item.matchedAddress === 'string' ? item.matchedAddress.trim() : '';
          const coords = isRecord(item.coordinates) ? item.coordinates : undefined;
          const lon = coords?.x;
          const lat = coords?.y;
          if (
            !matchedAddress ||
            typeof lon !== 'number' ||
            typeof lat !== 'number' ||
            !Number.isFinite(lon) ||
            !Number.isFinite(lat) ||
            lon < -180 ||
            lon > 180 ||
            lat < -90 ||
            lat > 90
          ) {
            throw serviceUnavailable(
              'Census Geocoder returned an address match with invalid coordinates.',
              { retryable: false },
            );
          }
          const exactKey = `${matchedAddress.toUpperCase()}|${lon}|${lat}`;
          if (seenExact.has(exactKey)) continue;
          seenExact.add(exactKey);
          distinct.push({
            matchedAddress,
            coordinates: { latitude: lat, longitude: lon },
          });
        }

        const [single] = distinct;
        if (!single) {
          throw notFound(`Census Geocoder found no usable match for "${address}".`, {
            reason: 'address_not_found',
            ...ctx.recoveryFor('address_not_found'),
          });
        }

        if (distinct.length > 1) {
          const addressCounts = new Map<string, number>();
          for (const match of distinct) {
            const key = match.matchedAddress.toUpperCase();
            addressCounts.set(key, (addressCounts.get(key) ?? 0) + 1);
          }
          const candidates = distinct.slice(0, MAX_AMBIGUOUS_CANDIDATES).map((match) => {
            const duplicate = (addressCounts.get(match.matchedAddress.toUpperCase()) ?? 0) > 1;
            return duplicate
              ? `${match.matchedAddress} (${match.coordinates.latitude}, ${match.coordinates.longitude})`
              : match.matchedAddress;
          });
          const countNote =
            distinct.length > candidates.length
              ? ` (showing ${candidates.length} of ${distinct.length} matches)`
              : '';
          throw validationError(
            `Address matched ${distinct.length} distinct locations${countNote}: ${candidates.join('; ')}.`,
            {
              reason: 'ambiguous_address',
              candidates,
              matchCount: distinct.length,
              ...ctx.recoveryFor('ambiguous_address'),
            },
          );
        }

        return single;
      },
      ctx,
      startedAt,
      totalBudgetMs,
      totalBudgetMs,
    );
  }

  private identifyWithBudget(
    latitude: number,
    longitude: number,
    ctx: Context,
    startedAt: number,
    totalBudgetMs: number,
    deadlineMs: number,
  ): Promise<FloodZoneResult> {
    const url = buildIdentifyUrl(latitude, longitude);
    return this.runWithBudget(
      'FEMA NFHL',
      async ({ signal, remainingMs }) => {
        const response = await fetchWithTimeout(
          url,
          Math.max(1, Math.min(this.timeoutMs, remainingMs)),
          ctx,
          { signal },
        );
        const text = await response.text();
        if (
          response.headers.get('content-type')?.toLowerCase().includes('html') ||
          isHtmlResponse(text)
        ) {
          throw serviceUnavailable('FEMA NFHL returned an HTML page instead of JSON.');
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch (error) {
          throw serviceUnavailable('FEMA NFHL returned a non-JSON response.', undefined, {
            cause: error,
          });
        }

        if (!isRecord(parsed)) {
          throw serviceUnavailable('FEMA NFHL returned a malformed identify response.', {
            retryable: false,
          });
        }

        if (parsed.error != null) {
          throw classifyArcGisError(parsed.error);
        }

        if (!Array.isArray(parsed.results)) {
          throw serviceUnavailable(
            'FEMA NFHL returned a malformed identify response without a results array.',
            { retryable: false },
          );
        }

        const features: IdentifyFeature[] = [];
        for (const entry of parsed.results) {
          if (
            !isRecord(entry) ||
            typeof entry.layerId !== 'number' ||
            !Number.isFinite(entry.layerId) ||
            !isRecord(entry.attributes)
          ) {
            throw serviceUnavailable('FEMA NFHL returned a malformed identify feature entry.', {
              retryable: false,
            });
          }
          features.push({
            layerId: entry.layerId,
            attributes: entry.attributes,
          });
        }

        const result = normalizeIdentifyResults(features, latitude, longitude);
        ctx.log.debug('NFHL identify complete', {
          mapped: result.mapped,
          floodZone: result.flood_zone,
          resultRows: features.length,
        });
        return result;
      },
      ctx,
      startedAt,
      totalBudgetMs,
      deadlineMs,
    );
  }
}

// --- Init/accessor pattern ---

let _service: NfhlService | undefined;

export function initNfhlService(config?: AppConfig): void {
  _service = new NfhlService(config);
}

export function getNfhlService(): NfhlService {
  if (!_service) {
    throw new Error('NfhlService not initialized — call initNfhlService() in setup()');
  }
  return _service;
}

export function resetNfhlService(): void {
  _service = undefined;
}
