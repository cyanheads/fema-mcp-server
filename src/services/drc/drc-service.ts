/**
 * @fileoverview FEMA open Disaster Recovery Centers (DRC) ArcGIS MapServer Layer 0 service.
 * Caches the nationwide open-center snapshot in a bounded in-process cache with single-flight
 * loading and per-caller cancellation isolation, falling back to per-disaster queries if the
 * layer ever reports `exceededTransferLimit: true`.
 * @module services/drc/drc-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import {
  type McpError,
  rateLimited,
  serializationError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { BoundedCache, fetchWithTimeout, isRecord } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';

const DRC_LAYER_0_QUERY_URL =
  'https://gis.fema.gov/arcgis/rest/services/FEMA/DRC/MapServer/0/query';
const DRC_CACHE_NAME = 'fema_drc_open_centers';
const DRC_CACHE_TTL_MS = 10 * 60 * 1000;
const DRC_CACHE_MAX_BYTES = 8 * 1024 * 1024;
const DRC_CACHE_MAX_ENTRIES = 128;
const DRC_MAX_TIMEOUT_MS = 5_000;
const SNAPSHOT_CACHE_KEY = 'snapshot';

const DAY_FIELDS = [
  ['sunday', 'sunday_open_tm', 'sunday_close_tm'],
  ['monday', 'monday_open_tm', 'monday_close_tm'],
  ['tuesday', 'tuesday_open_tm', 'tuesday_close_tm'],
  ['wednesday', 'wednesday_open_tm', 'wednesday_close_tm'],
  ['thursday', 'thursday_open_tm', 'thursday_close_tm'],
  ['friday', 'friday_open_tm', 'friday_close_tm'],
  ['saturday', 'saturday_open_tm', 'saturday_close_tm'],
] as const;

const DRC_OUT_FIELDS = [
  'drc_id',
  'primary_disaster',
  'secondary_disaster',
  'drc_name',
  'drc_type_cd',
  'drc_type_desc',
  'street_1',
  'street_2',
  'city',
  'county_parish',
  'state',
  'zip',
  'latitude',
  'longitude',
  'status',
  'actual_open_date',
  'planned_close_date',
  'temp_close_start_dt',
  'temp_close_end_dt',
  ...DAY_FIELDS.flatMap(([, openKey, closeKey]) => [openKey, closeKey]),
  'notes',
  'last_report_date',
].join(',');

export type RecoveryCenterDay = (typeof DAY_FIELDS)[number][0];

export interface RecoveryCenterHours {
  close: string | null;
  day: RecoveryCenterDay;
  open: string | null;
}

export interface RecoveryCenter {
  actual_open_date?: string;
  city?: string;
  county?: string;
  drc_id?: number;
  drc_type?: string;
  hours: RecoveryCenterHours[];
  last_report_date?: string;
  latitude?: number;
  longitude?: number;
  name: string;
  notes?: string;
  planned_close_date?: string;
  primary_disaster?: number;
  secondary_disaster?: number;
  state?: string;
  status?: string;
  street_1?: string;
  street_2?: string;
  temp_close_end_date?: string;
  temp_close_start_date?: string;
  zip?: string;
}

const RawDrcAttributesSchema = z.object({
  drc_id: z.number().finite().nullish(),
  primary_disaster: z.number().int().nullish(),
  secondary_disaster: z.number().int().nullish(),
  drc_name: z.string().nullish(),
  drc_type_cd: z.string().nullish(),
  drc_type_desc: z.string().nullish(),
  street_1: z.string().nullish(),
  street_2: z.string().nullish(),
  city: z.string().nullish(),
  county_parish: z.string().nullish(),
  state: z.string().nullish(),
  zip: z.string().nullish(),
  latitude: z.number().finite().nullish(),
  longitude: z.number().finite().nullish(),
  status: z.string().nullish(),
  actual_open_date: z.number().finite().nullish(),
  planned_close_date: z.number().finite().nullish(),
  temp_close_start_dt: z.number().finite().nullish(),
  temp_close_end_dt: z.number().finite().nullish(),
  sunday_open_tm: z.string().nullish(),
  sunday_close_tm: z.string().nullish(),
  monday_open_tm: z.string().nullish(),
  monday_close_tm: z.string().nullish(),
  tuesday_open_tm: z.string().nullish(),
  tuesday_close_tm: z.string().nullish(),
  wednesday_open_tm: z.string().nullish(),
  wednesday_close_tm: z.string().nullish(),
  thursday_open_tm: z.string().nullish(),
  thursday_close_tm: z.string().nullish(),
  friday_open_tm: z.string().nullish(),
  friday_close_tm: z.string().nullish(),
  saturday_open_tm: z.string().nullish(),
  saturday_close_tm: z.string().nullish(),
  notes: z.string().nullish(),
  last_report_date: z.number().finite().nullish(),
});

const RawArcGisQueryResponseSchema = z.object({
  features: z.array(
    z.object({
      attributes: RawDrcAttributesSchema,
    }),
  ),
  exceededTransferLimit: z.boolean().optional(),
});

type RawDrcAttributes = z.infer<typeof RawDrcAttributesSchema>;

type DrcCacheEntry =
  | {
      readonly kind: 'snapshot';
      readonly byDisaster: ReadonlyMap<number, readonly RecoveryCenter[]>;
    }
  | { readonly kind: 'overflow' }
  | { readonly kind: 'disaster'; readonly centers: readonly RecoveryCenter[] };

/** Detect HTML error or maintenance pages masquerading as JSON responses. */
function isHtmlResponse(text: string): boolean {
  return /^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text);
}

/** Return a trimmed non-blank string, or `undefined` when absent or whitespace-only. */
function cleanString(value: string | null | undefined): string | undefined {
  if (!value) return;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Return a finite number (normalizing `-0` to `0`), or `undefined` when absent. */
function cleanNumber(value: number | null | undefined): number | undefined {
  if (value == null) return;
  return value === 0 ? 0 : value;
}

/** Return a positive safe integer disaster number, or `undefined` when absent. */
function cleanDisasterNumber(value: number | null | undefined): number | undefined {
  if (value == null || value <= 0) return;
  return value;
}

/** Convert an ArcGIS epoch-millisecond timestamp to ISO 8601 UTC, omitting invalid/null values. */
function epochMsToIso(value: number | null | undefined): string | undefined {
  if (value == null) return;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Classify an ArcGIS HTTP 200 `{ error }` envelope into an operational `McpError`. */
function classifyArcGisError(rawError: unknown): McpError {
  const errObj = isRecord(rawError) ? rawError : undefined;
  const code = typeof errObj?.code === 'number' ? errObj.code : undefined;
  const rawMessage = typeof errObj?.message === 'string' ? errObj.message.trim() : undefined;
  const suffix = rawMessage ? `: ${rawMessage}` : '.';
  const codeLabel = code !== undefined ? ` (code ${code})` : '';
  const data = code !== undefined ? { arcgisCode: code } : undefined;

  if (code === 429) {
    return rateLimited(
      `FEMA DRC ArcGIS service rate-limited the request${codeLabel}${suffix}`,
      data,
    );
  }
  if (code === 408 || code === 504) {
    return timeout(`FEMA DRC ArcGIS service reported a timeout${codeLabel}${suffix}`, data);
  }
  return serviceUnavailable(`FEMA DRC ArcGIS service returned an error${codeLabel}${suffix}`, data);
}

/** Normalize one validated Layer 0 attribute record; skip rows without a non-blank `drc_name`. */
function normalizeCenter(raw: RawDrcAttributes): RecoveryCenter | undefined {
  const name = cleanString(raw.drc_name);
  if (!name) return;

  const drcId = cleanNumber(raw.drc_id);
  const drcType = cleanString(raw.drc_type_desc) ?? cleanString(raw.drc_type_cd);
  const primaryDisaster = cleanDisasterNumber(raw.primary_disaster);
  const secondaryDisaster = cleanDisasterNumber(raw.secondary_disaster);
  const street1 = cleanString(raw.street_1);
  const street2 = cleanString(raw.street_2);
  const city = cleanString(raw.city);
  const county = cleanString(raw.county_parish);
  const state = cleanString(raw.state);
  const zip = cleanString(raw.zip);
  const latitude = cleanNumber(raw.latitude);
  const longitude = cleanNumber(raw.longitude);
  const status = cleanString(raw.status);
  const actualOpenDate = epochMsToIso(raw.actual_open_date);
  const plannedCloseDate = epochMsToIso(raw.planned_close_date);
  const tempCloseStartDate = epochMsToIso(raw.temp_close_start_dt);
  const tempCloseEndDate = epochMsToIso(raw.temp_close_end_dt);
  const lastReportDate = epochMsToIso(raw.last_report_date);
  // Keep non-blank notes verbatim so multiline and edge-spaced text reaches lossless JSON fallback.
  const notes = raw.notes && raw.notes.trim().length > 0 ? raw.notes : undefined;

  const hours: RecoveryCenterHours[] = [];
  for (const [day, openKey, closeKey] of DAY_FIELDS) {
    const open = cleanString(raw[openKey]) ?? null;
    const close = cleanString(raw[closeKey]) ?? null;
    if (open !== null || close !== null) {
      hours.push({ day, open, close });
    }
  }

  return {
    ...(drcId !== undefined ? { drc_id: drcId } : {}),
    name,
    ...(drcType !== undefined ? { drc_type: drcType } : {}),
    ...(primaryDisaster !== undefined ? { primary_disaster: primaryDisaster } : {}),
    ...(secondaryDisaster !== undefined ? { secondary_disaster: secondaryDisaster } : {}),
    ...(street1 !== undefined ? { street_1: street1 } : {}),
    ...(street2 !== undefined ? { street_2: street2 } : {}),
    ...(city !== undefined ? { city } : {}),
    ...(county !== undefined ? { county } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(zip !== undefined ? { zip } : {}),
    ...(latitude !== undefined ? { latitude } : {}),
    ...(longitude !== undefined ? { longitude } : {}),
    ...(status !== undefined ? { status } : {}),
    hours,
    ...(actualOpenDate !== undefined ? { actual_open_date: actualOpenDate } : {}),
    ...(plannedCloseDate !== undefined ? { planned_close_date: plannedCloseDate } : {}),
    ...(tempCloseStartDate !== undefined ? { temp_close_start_date: tempCloseStartDate } : {}),
    ...(tempCloseEndDate !== undefined ? { temp_close_end_date: tempCloseEndDate } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(lastReportDate !== undefined ? { last_report_date: lastReportDate } : {}),
  };
}

/** Deterministic `drc_id ASC` comparator, placing records without `drc_id` last by name. */
function compareCenters(a: RecoveryCenter, b: RecoveryCenter): number {
  if (a.drc_id !== undefined && b.drc_id !== undefined && a.drc_id !== b.drc_id) {
    return a.drc_id - b.drc_id;
  }
  if (a.drc_id !== undefined && b.drc_id === undefined) return -1;
  if (a.drc_id === undefined && b.drc_id !== undefined) return 1;
  return a.name.localeCompare(b.name);
}

/** Index normalized centers by `primary_disaster` and distinct `secondary_disaster`. */
function indexCentersByDisaster(
  centers: readonly RecoveryCenter[],
): Map<number, readonly RecoveryCenter[]> {
  const index = new Map<number, RecoveryCenter[]>();
  const add = (disasterNumber: number, center: RecoveryCenter) => {
    const bucket = index.get(disasterNumber);
    if (bucket) bucket.push(center);
    else index.set(disasterNumber, [center]);
  };
  for (const center of centers) {
    if (center.primary_disaster !== undefined) add(center.primary_disaster, center);
    if (
      center.secondary_disaster !== undefined &&
      center.secondary_disaster !== center.primary_disaster
    ) {
      add(center.secondary_disaster, center);
    }
  }
  return index;
}

/** Deep-clone cached recovery centers so caller mutations cannot corrupt the shared cache. */
function cloneCenters(centers: readonly RecoveryCenter[]): RecoveryCenter[] {
  return centers.map((center) => ({
    ...center,
    hours: center.hours.map((entry) => ({ ...entry })),
  }));
}

/** Build the Layer 0 ArcGIS REST query URL for a SQL `where` clause. */
function buildQueryUrl(where: string): string {
  const url = new URL(DRC_LAYER_0_QUERY_URL);
  url.searchParams.set('where', where);
  url.searchParams.set('outFields', DRC_OUT_FIELDS);
  url.searchParams.set('orderByFields', 'drc_id ASC');
  url.searchParams.set('returnGeometry', 'false');
  url.searchParams.set('f', 'json');
  return url.toString();
}

export class DrcService {
  private readonly timeoutMs: number;
  private readonly cache: BoundedCache<DrcCacheEntry>;

  constructor(_config?: AppConfig) {
    this.timeoutMs = Math.max(1, Math.min(getServerConfig().requestTimeoutMs, DRC_MAX_TIMEOUT_MS));
    this.cache = new BoundedCache<DrcCacheEntry>({
      name: DRC_CACHE_NAME,
      maxBytes: DRC_CACHE_MAX_BYTES,
      maxEntries: DRC_CACHE_MAX_ENTRIES,
      ttlMs: DRC_CACHE_TTL_MS,
    });
  }

  /**
   * Return open Disaster Recovery Centers serving `disasterNumber` (as primary or secondary
   * disaster), ordered by `drc_id ASC`. Shares a single 10-minute nationwide Layer 0 snapshot
   * across callers, falling back to cached per-disaster queries if the layer reports
   * `exceededTransferLimit: true`.
   */
  async getOpenCentersForDisaster(disasterNumber: number, ctx: Context): Promise<RecoveryCenter[]> {
    if (!Number.isSafeInteger(disasterNumber) || disasterNumber <= 0) {
      throw new RangeError(
        `Disaster number must be a positive safe integer, received ${String(disasterNumber)}.`,
      );
    }

    const entry = await this.cache.getOrLoad(
      SNAPSHOT_CACHE_KEY,
      (loadSignal) => this.loadSnapshot(ctx, loadSignal),
      { signal: ctx.signal },
    );

    if (entry.kind === 'snapshot') {
      const centers = entry.byDisaster.get(disasterNumber);
      return centers ? cloneCenters(centers) : [];
    }

    const perDisaster = await this.cache.getOrLoad(
      `disaster:${disasterNumber}`,
      (loadSignal) => this.loadPerDisaster(disasterNumber, ctx, loadSignal),
      { signal: ctx.signal },
    );
    return perDisaster.kind === 'disaster' ? cloneCenters(perDisaster.centers) : [];
  }

  private async loadSnapshot(ctx: Context, loadSignal: AbortSignal): Promise<DrcCacheEntry> {
    const { centers, exceededTransferLimit } = await this.queryLayer0('1=1', ctx, loadSignal);
    if (exceededTransferLimit) {
      ctx.log.warning(
        'FEMA DRC Layer 0 snapshot hit exceededTransferLimit; caching overflow marker and falling back to per-disaster queries',
        { returnedCenters: centers.length },
      );
      return { kind: 'overflow' };
    }
    const byDisaster = indexCentersByDisaster(centers);
    ctx.log.debug('FEMA DRC Layer 0 snapshot cached', {
      centers: centers.length,
      disasters: byDisaster.size,
    });
    return { kind: 'snapshot', byDisaster };
  }

  private async loadPerDisaster(
    disasterNumber: number,
    ctx: Context,
    loadSignal: AbortSignal,
  ): Promise<DrcCacheEntry> {
    const where = `primary_disaster=${disasterNumber} OR secondary_disaster=${disasterNumber}`;
    const { centers, exceededTransferLimit } = await this.queryLayer0(where, ctx, loadSignal);
    if (exceededTransferLimit) {
      ctx.log.warning('FEMA DRC per-disaster fallback query hit exceededTransferLimit', {
        disasterNumber,
        returnedCenters: centers.length,
      });
    }
    return { kind: 'disaster', centers };
  }

  private async queryLayer0(
    where: string,
    ctx: Context,
    loadSignal: AbortSignal,
  ): Promise<{ centers: RecoveryCenter[]; exceededTransferLimit: boolean }> {
    const url = buildQueryUrl(where);
    const response = await fetchWithTimeout(url, this.timeoutMs, ctx, { signal: loadSignal });
    const text = await response.text();

    if (
      response.headers.get('content-type')?.toLowerCase().includes('html') ||
      isHtmlResponse(text)
    ) {
      throw serviceUnavailable('FEMA DRC ArcGIS service returned an HTML page instead of JSON.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw serializationError('FEMA DRC ArcGIS service returned a non-JSON response.', undefined, {
        cause: error,
      });
    }

    if (!isRecord(parsed)) {
      throw serializationError('FEMA DRC ArcGIS service returned a malformed JSON payload.');
    }

    if (parsed.error != null) {
      throw classifyArcGisError(parsed.error);
    }

    const validated = RawArcGisQueryResponseSchema.safeParse(parsed);
    if (!validated.success) {
      throw serializationError(
        'FEMA DRC ArcGIS service returned a payload that failed schema validation.',
        undefined,
        { cause: validated.error },
      );
    }

    const centers: RecoveryCenter[] = [];
    let skipped = 0;
    for (const feature of validated.data.features) {
      const normalized = normalizeCenter(feature.attributes);
      if (normalized) centers.push(normalized);
      else skipped++;
    }
    if (skipped > 0) {
      ctx.log.debug('Skipped FEMA DRC Layer 0 features missing drc_name', { skipped });
    }
    centers.sort(compareCenters);
    return {
      centers,
      exceededTransferLimit: validated.data.exceededTransferLimit === true,
    };
  }
}

// --- Init/accessor pattern ---

let _service: DrcService | undefined;

export function initDrcService(config?: AppConfig): void {
  _service = new DrcService(config);
}

export function getDrcService(): DrcService {
  if (!_service) {
    throw new Error('DrcService not initialized — call initDrcService() in setup()');
  }
  return _service;
}

export function resetDrcService(): void {
  _service = undefined;
}
