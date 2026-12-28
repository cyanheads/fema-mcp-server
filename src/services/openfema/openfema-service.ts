/**
 * @fileoverview OpenFEMA API service — wraps the public OpenFEMA REST API with OData
 * parameter encoding, per-dataset API version resolution from the OpenFEMA dataset
 * catalog, response parsing, error classification, and retry logic.
 * @module services/openfema/openfema-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  requestCancelled,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { fetchWithTimeout, isRecord, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import {
  type DatasetDeprecation,
  type DatasetPage,
  type OpenFemaCatalogRow,
  type OpenFemaDeprecationInformation,
  type OpenFemaEnvelope,
  type OpenFemaErrorDetail,
  type OpenFemaErrorResponse,
  type OpenFemaQueryOptions,
  type RawDisasterDeclaration,
  type RawDisasterFunding,
  type RawHousingAssistance,
  type RawNfipClaim,
  type RawPaApplicant,
  type RawPaProject,
  rawDisasterFundingSchema,
} from './types.js';

const DISASTER_FUNDING_SELECT = Object.keys(rawDisasterFundingSchema.shape).join(',');

/** How long a fetched dataset catalog is trusted before the next refresh. */
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
/** After a failed refresh, how long the previous catalog keeps serving before another attempt. */
const CATALOG_RETRY_MS = 5 * 60 * 1000;

/**
 * Escape a string value for embedding in an OData string literal (single-quoted).
 * OData 3 escapes a literal single quote as two consecutive single quotes ('').
 * Without this, user-supplied strings containing ' can break out of the literal
 * and alter the filter structure.
 */
export function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

/** Build encoded OData query parts — uses %24 prefix for $ params (Akamai requirement). */
function buildODataQueryParts(opts: OpenFemaQueryOptions): string[] {
  const parts: string[] = [];
  if (opts.inlinecount !== false) parts.push('%24inlinecount=allpages');
  if (opts.filter) parts.push(`%24filter=${encodeURIComponent(opts.filter)}`);
  if (opts.select) parts.push(`%24select=${encodeURIComponent(opts.select)}`);
  if (opts.orderby) parts.push(`%24orderby=${encodeURIComponent(opts.orderby)}`);
  if (opts.top !== undefined) parts.push(`%24top=${opts.top}`);
  if (opts.skip !== undefined) parts.push(`%24skip=${opts.skip}`);
  return parts;
}

/** Detect HTML response (Drupal 404 pages, the CDN's 400 page). */
function isHtmlResponse(text: string): boolean {
  return /^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text);
}

/**
 * URL length past which an HTML 400 is the CDN refusing an over-long request. The CDN in front
 * of OpenFEMA answers URLs past about 8,900 characters with its own HTML 400 before OpenFEMA
 * sees them, whatever the endpoint (measured 2026-10-16: refused between 8,909 and 8,912
 * characters, the cutoff moving with the request's headers); below that, an unknown or
 * unserved endpoint answers 404. An HTML 400 for a shorter URL keeps the missing-endpoint
 * reading.
 */
const LONG_URL = 8_000;

/** The CDN's measured cutoff, as the request_too_long message names it. */
const CDN_URL_LIMIT = 8_900;

/** A refused URL between LONG_URL and the cutoff is named close to the limit, never past it. */
function requestTooLong(urlLength: number, ctx: Context, cause: McpError): McpError {
  const relation = urlLength > CDN_URL_LIMIT ? 'past' : 'close to';
  return validationError(
    `OpenFEMA refused the request: its URL is ${urlLength.toLocaleString('en-US')} characters long, ${relation} the roughly 8,900 characters OpenFEMA accepts.`,
    { reason: 'request_too_long', urlLength, ...ctx.recoveryFor('request_too_long') },
    { cause },
  );
}

/**
 * The catalog endpoint. OpenFEMA serves it at v1, but the catalog lists itself as `DataSets`
 * (`/v1/DataSets`, which serves the same rows).
 */
const CATALOG_DATASET = 'OpenFemaDataSets';
const CATALOG_VERSION = 1;
const FIELD_LOOKUP_TIMEOUT_MS = 2000;

/** A data-page URL as a lookup key: OpenFEMA links the same page in different letter cases. */
const pageKey = (url: string) => url.trim().toLowerCase().replace(/\/+$/, '');

/**
 * Map each catalog entry's `dataDictionary` page to its catalog name — the page a deprecated
 * version's `depNewUrl` points at, so the replacement can be named as a dataset.
 */
function buildPageMap(rows: OpenFemaCatalogRow[]): Map<string, string> {
  const pages = new Map<string, string>();
  for (const { name, dataDictionary } of rows) {
    if (typeof name === 'string' && typeof dataDictionary === 'string' && dataDictionary.trim()) {
      pages.set(pageKey(dataDictionary), name);
    }
  }
  return pages;
}

/**
 * Index each catalog entry's `webService` path segment and catalog `name` — OpenFEMA serves
 * both (`OpenFemaDataSetFields` and `DataSetFields`) — to the highest listed version and the
 * canonical catalog `name` used to share field-lookup cache entries across aliases.
 */
function buildCatalogIndex(rows: OpenFemaCatalogRow[]): {
  versions: Map<string, number>;
  catalogNames: Map<string, string>;
} {
  const versions = new Map<string, number>();
  const catalogNames = new Map<string, string>();
  for (const { name, version, webService } of rows) {
    if (typeof webService !== 'string' || typeof version !== 'number') continue;
    if (!Number.isInteger(version) || version < 1) continue;
    const entity = webService
      .replace(/[?#].*$/, '')
      .split('/')
      .filter(Boolean)
      .pop();
    const canonical = text(name);
    for (const key of [entity, canonical]) {
      if (key && version > (versions.get(key) ?? 0)) {
        versions.set(key, version);
        if (canonical) catalogNames.set(key, canonical);
      }
    }
  }
  return { versions, catalogNames };
}

function unknownDataset(dataset: string, ctx: Context, detail: string): McpError {
  return notFound(`Dataset "${dataset}" ${detail}`, {
    reason: 'unknown_dataset',
    dataset,
    ...ctx.recoveryFor('unknown_dataset'),
  });
}

/** Builds the error for an entity whose endpoint OpenFEMA answers with its 404 page. */
type MissingEndpoint = (entity: string, ctx: Context) => McpError;

/** A pinned or catalog entity with no endpoint. */
const notAtOpenFema: MissingEndpoint = (entity, ctx) =>
  unknownDataset(entity, ctx, 'was not found at OpenFEMA.');

/** A name the catalog lists (so `resolveVersion` accepted it) whose endpoint is absent. */
const notServed: MissingEndpoint = (dataset, ctx) =>
  notFound(
    `Dataset "${dataset}" is listed in the OpenFEMA dataset catalog, but OpenFEMA does not serve it through the API.`,
    { reason: 'dataset_not_served', dataset, ...ctx.recoveryFor('dataset_not_served') },
  );

// --- OpenFEMA 400 classification ---

type ODataParam = 'filter' | 'select' | 'orderby';
type ODataReason =
  | 'invalid_filter'
  | 'invalid_select'
  | 'invalid_orderby'
  | 'invalid_odata_syntax'
  | 'filter_too_complex';

const ODATA_PARAMS: readonly ODataParam[] = ['filter', 'select', 'orderby'];
const REASON_BY_PARAM: Record<ODataParam, ODataReason> = {
  filter: 'invalid_filter',
  select: 'invalid_select',
  orderby: 'invalid_orderby',
};
const UNKNOWN_FIELD_RECOVERY: Record<ODataParam, string> = {
  select:
    'Pick field names from the available fields listed above, separated by single commas (case-sensitive).',
  filter:
    "Pick field names from the available fields listed above (case-sensitive), put string values in single quotes (state eq 'TX', not state eq TX), and compare numbers unquoted.",
  orderby:
    'Pick a field name from the available fields listed above (case-sensitive), optionally followed by asc or desc (e.g., declarationDate desc).',
};

/** Marks unknown-field 400s raised in `exchange` without leaking internal metadata onto `error.data`. */
const unknownFieldErrors = new WeakMap<McpError, { clause: ODataParam; field: string }>();

/** Build a RequestCancelled error preserving the caller abort reason's message and cause. */
function cancelError(reason: unknown, fallbackCause?: unknown): McpError {
  const rawMessage =
    typeof reason === 'string' ? reason : isRecord(reason) ? reason.message : undefined;
  return requestCancelled(text(rawMessage) ?? 'Request cancelled.', undefined, {
    cause: reason ?? fallbackCause,
  });
}

/** Value ranges of the OData integer types OpenFEMA names in type errors. */
const INTEGER_RANGES: Record<string, readonly [min: number, max: number]> = {
  SByte: [-128, 127],
  Byte: [0, 255],
  Int16: [-32_768, 32_767],
  Int32: [-2_147_483_648, 2_147_483_647],
  Int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
};

/** `Invalid data type of: <sent> for "<Entity>"."<field>" expected to be one of [<types>]` */
const TYPE_ERROR =
  /Invalid data type of: (\w+) for "[^"]*"\."([^"]+)" expected to be one of \[([^\]]*)\]/;
/** `Invalid date for "<Entity>"."<field>"`, `Invalid UUID for …` — a quoted value the field cannot read. */
const UNREADABLE_VALUE = /Invalid (\w+) for "[^"]*"\."([^"]+)"/;
const UNKNOWN_FIELD = /field "([^"]+)" not found/i;
const FRACTIONAL = /Decimal|Double|Single/;
/** `Query too complex - maximum nesting depth of 100 exceeded` — untyped, `OF_OQP_000`. */
const NESTING_LIMIT = /maximum nesting depth/i;

type FieldKind = 'date' | 'guid' | 'text' | 'boolean' | 'integer' | 'number';

const HOW_TO_COMPARE: Record<FieldKind, string> = {
  date: "holds dates — compare it with a quoted ISO 8601 timestamp such as '2024-01-01T00:00:00.000Z'",
  guid: 'holds GUIDs — compare it with a quoted GUID',
  text: 'holds text — put the value in single quotes',
  boolean: 'holds true/false — compare it with unquoted true or false',
  integer: 'holds whole numbers — compare it with an unquoted number with no decimal places',
  number: 'holds numbers — compare it with an unquoted number',
};

/** What a field holds, from the OData types OpenFEMA says it accepts — the most specific type wins. */
function fieldKind(accepted: string[]): FieldKind | undefined {
  if (accepted.some((type) => type.startsWith('Date'))) return 'date';
  if (accepted.includes('Guid')) return 'guid';
  if (accepted.includes('String')) return 'text';
  if (accepted.includes('Boolean')) return 'boolean';
  if (accepted.some((type) => FRACTIONAL.test(type))) return 'number';
  if (accepted.some((type) => INTEGER_RANGES[type])) return 'integer';
  return;
}

/** Message for a `$filter` value whose type the field rejects — an out-of-range integer or a mismatched type. */
function filterTypeMessage(sent: string, field: string, accepted: string[]): string {
  const kind = fieldKind(accepted);
  const sentRange = INTEGER_RANGES[sent];
  const acceptedRanges = accepted.flatMap((type) => {
    const range = INTEGER_RANGES[type];
    return range ? [range] : [];
  });
  if (sentRange && acceptedRanges.length > 0 && (kind === 'integer' || kind === 'number')) {
    const min = Math.min(...acceptedRanges.map(([lo]) => lo));
    const max = Math.max(...acceptedRanges.map(([, hi]) => hi));
    if (sentRange[1] > max) {
      return field === 'disasterNumber'
        ? 'Disaster number is outside the valid FEMA range (1–32767).'
        : `Invalid filter: the number compared with "${field}" is outside the range that field holds (${min} to ${max}).`;
    }
  }
  const lead = `Invalid filter: the value compared with "${field}" has the wrong type.`;
  return kind ? `${lead} "${field}" ${HOW_TO_COMPARE[kind]}.` : lead;
}

/** Message for a quoted `$filter` value OpenFEMA could not read as the field's type. */
function unreadableValueMessage(what: string, field: string): string {
  const lead = `Invalid filter: OpenFEMA could not read the value compared with "${field}".`;
  const kind = /^date/i.test(what) ? 'date' : /^(uuid|guid)$/i.test(what) ? 'guid' : undefined;
  return kind ? `${lead} "${field}" ${HOW_TO_COMPARE[kind]}.` : lead;
}

/**
 * Classify an OpenFEMA JSON 400 by the clause its `type` names. Messages are built
 * from the parameter and field names alone — upstream text (parse offsets, OData
 * type names) never reaches the caller. A filter past OpenFEMA's nesting limit is
 * `filter_too_complex`; any other untyped parser error is attributed to the only
 * expression supplied, or reported as `invalid_odata_syntax` when several were.
 */
function classifyODataError(
  detail: OpenFemaErrorDetail,
  opts: OpenFemaQueryOptions,
  dataset: string,
): { reason: ODataReason; message: string; unknownField?: { clause: ODataParam; field: string } } {
  if (NESTING_LIMIT.test(detail.message ?? '')) {
    return {
      reason: 'filter_too_complex',
      message:
        'Invalid filter: the expression nests more than 100 levels deep, the most OpenFEMA allows. Every and/or adds a level, so a filter holds at most about 90 chained comparisons.',
    };
  }

  const clause = /\$(filter|select|orderby)\b/i.exec(detail.type ?? '')?.[1]?.toLowerCase() as
    | ODataParam
    | undefined;

  if (!clause) {
    const supplied = ODATA_PARAMS.filter((param) => opts[param]);
    const [only] = supplied;
    if (only && supplied.length === 1) {
      const what = only === 'select' ? 'field list' : 'expression';
      return {
        reason: REASON_BY_PARAM[only],
        message: `Invalid ${only}: OpenFEMA could not parse the ${what}.`,
      };
    }
    return {
      reason: 'invalid_odata_syntax',
      message:
        supplied.length > 0
          ? `Invalid OData syntax: OpenFEMA could not parse one of ${supplied.join(', ')} and did not say which.`
          : 'Invalid OData syntax: OpenFEMA could not parse the request.',
    };
  }

  const reason = REASON_BY_PARAM[clause];
  const text = detail.message ?? '';
  const unknownField = UNKNOWN_FIELD.exec(text)?.[1];
  if (unknownField) {
    const tail =
      clause === 'filter'
        ? 'Field names are case-sensitive, and a string value without single quotes is read as a field name.'
        : 'Field names are case-sensitive.';
    return {
      reason,
      message: `Invalid ${clause}: field "${unknownField}" does not exist in ${dataset}. ${tail}`,
      unknownField: { clause, field: unknownField },
    };
  }
  if (clause === 'filter') {
    const typeError = TYPE_ERROR.exec(text);
    if (typeError) {
      const [, sent = '', field = '', accepted = ''] = typeError;
      const types = accepted.split(',').map((type) => type.trim());
      return { reason, message: filterTypeMessage(sent, field, types) };
    }
    const unreadable = UNREADABLE_VALUE.exec(text);
    if (unreadable) {
      const [, what = '', field = ''] = unreadable;
      return { reason, message: unreadableValueMessage(what, field) };
    }
  }
  return { reason, message: `Invalid ${clause}: OpenFEMA rejected the expression.` };
}

/** A non-blank string, trimmed; undefined otherwise. */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The deprecation a response's `metadata.DeprecationInformation` carries, if any. */
function readDeprecation(
  info: OpenFemaDeprecationInformation | undefined,
): DatasetDeprecation | undefined {
  if (!info || typeof info !== 'object') return;
  const date = text(info.depDate);
  const message = text(info.depApiMessage) ?? text(info.depWebMessage);
  const replacementUrl = text(info.depNewUrl);
  if (!date && !message && !replacementUrl) return;
  return {
    ...(date ? { date } : {}),
    ...(message ? { message } : {}),
    ...(replacementUrl ? { replacementUrl } : {}),
  };
}

// --- Service ---

export class OpenFemaService {
  /** API root without a version segment, e.g. `https://www.fema.gov/api/open`. */
  private readonly apiRoot: string;
  private readonly timeoutMs: number;
  private catalog:
    | {
        versions: ReadonlyMap<string, number>;
        /** Resolved dataset key (`webService` segment, catalog `name`, or alias) → canonical catalog `name`. */
        catalogNames: ReadonlyMap<string, string>;
        /** Lowercased `dataDictionary` page → catalog name. */
        pages: ReadonlyMap<string, string>;
        /** Settled non-empty field lists keyed by `${catalogName}:${version}`, cleared on catalog refresh. */
        fields: Map<string, readonly string[]>;
        expiresAt: number;
      }
    | undefined;
  private catalogRefresh: Promise<ReadonlyMap<string, number>> | undefined;

  constructor(_config: AppConfig, _storage: StorageService) {
    const srv = getServerConfig();
    this.apiRoot = srv.baseUrl;
    this.timeoutMs = srv.requestTimeoutMs;
  }

  /**
   * Fetch a page from any OpenFEMA dataset, at the API version the OpenFEMA dataset
   * catalog lists for it. Returns the data array, the total count, and the version's
   * deprecation notice when the response carries one, with the replacement's catalog name
   * when its data page is listed. `deadlineMs` lowers the request's total retry budget below
   * the configured timeout, for a caller chaining requests under one deadline.
   */
  async fetchDataset<T>(
    dataset: string,
    opts: OpenFemaQueryOptions,
    ctx: Context,
    { deadlineMs }: { deadlineMs?: number } = {},
  ): Promise<DatasetPage<T>> {
    const started = Date.now();
    /** Bound this caller's catalog wait only. The data read uses the remaining retry
     * budget so expiry is a timeout and only caller cancellation aborts the retry loop. */
    const catalogSignal =
      deadlineMs === undefined
        ? ctx.signal
        : AbortSignal.any([ctx.signal, AbortSignal.timeout(deadlineMs)]);
    const version = await this.resolveVersion(dataset, ctx, catalogSignal);
    const remaining = deadlineMs === undefined ? undefined : deadlineMs - (Date.now() - started);
    if (remaining !== undefined && remaining <= 0) {
      throw timeout(`The OpenFEMA ${dataset} read timed out.`, {
        dataset,
        reason: 'retry_deadline_exceeded',
        ...ctx.recoveryFor('retry_deadline_exceeded'),
      });
    }
    // The catalog lists itself only as `DataSets`, so its `OpenFemaDataSets` alias is no listed name.
    const missing = dataset === CATALOG_DATASET ? notAtOpenFema : notServed;
    let page: DatasetPage<T>;
    try {
      page = await this.request<T>(dataset, version, opts, ctx, {
        missing,
        deadlineMs: remaining,
        requireCount: true,
        requireRows: true,
      });
    } catch (error) {
      if (!(error instanceof McpError)) throw error;
      const unknown = unknownFieldErrors.get(error);
      if (!unknown) throw error;
      const remainingForFields =
        deadlineMs === undefined ? undefined : deadlineMs - (Date.now() - started);
      const fields = await this.lookupDatasetFields(dataset, version, ctx, remainingForFields);
      if (!fields) throw error;
      const availableFields = fields.filter((field) => field !== unknown.field);
      if (availableFields.length === 0) throw error;
      const rejectedWasSampled = availableFields.length < fields.length;
      const hint = rejectedWasSampled
        ? `${UNKNOWN_FIELD_RECOVERY[unknown.clause]} Field "${unknown.field}" appears in a sample row but was rejected by OpenFEMA for ${unknown.clause} (for example, nested object or array fields cannot be used in every OData clause); call fema_query_dataset with limit: 1 to inspect one row's shape.`
        : UNKNOWN_FIELD_RECOVERY[unknown.clause];
      throw validationError(
        `${error.message} Available fields (${availableFields.length}): ${availableFields.join(', ')}.`,
        {
          ...error.data,
          availableFields,
          recovery: { hint },
        },
        { cause: error.cause },
      );
    }
    if (page.rows.some((row) => !isRecord(row))) {
      throw serviceUnavailable('OpenFEMA returned a malformed dataset record.', { dataset });
    }
    const url = page.deprecation?.replacementUrl;
    const replacement = url ? this.catalog?.pages.get(pageKey(url)) : undefined;
    if (!replacement || replacement === dataset || !page.deprecation) return page;
    return { ...page, deprecation: { ...page.deprecation, replacementDataset: replacement } };
  }

  /**
   * Fetch disaster declaration summaries. `deadlineMs` lowers the request's total retry
   * budget below the configured timeout, for a caller chaining requests under one deadline;
   * `signal` ends the request early, alongside the request context's own cancellation.
   */
  fetchDisasters(
    opts: OpenFemaQueryOptions,
    ctx: Context,
    options: { deadlineMs?: number; signal?: AbortSignal } = {},
  ): Promise<DatasetPage<RawDisasterDeclaration>> {
    return this.request<RawDisasterDeclaration>(
      'DisasterDeclarationsSummaries',
      2,
      opts,
      ctx,
      options,
    );
  }

  /** Read one disaster-wide funding summary under a two-second body-inclusive deadline. */
  async fetchDisasterFunding(
    disasterNumber: number,
    ctx: Context,
    signal: AbortSignal,
  ): Promise<RawDisasterFunding | undefined> {
    const { rows } = await this.exchange<unknown>(
      'FemaWebDisasterSummaries',
      1,
      {
        filter: `disasterNumber eq ${disasterNumber}`,
        select: DISASTER_FUNDING_SELECT,
        top: 1,
      },
      ctx,
      {
        signal: AbortSignal.any([ctx.signal, signal]),
        timeoutMs: Math.min(this.timeoutMs, 2000),
        missing: notAtOpenFema,
        requireRows: true,
      },
    );
    if (rows.length === 0) return;
    const row = rawDisasterFundingSchema.safeParse(rows[0]);
    if (!row.success)
      throw serviceUnavailable('OpenFEMA returned an invalid disaster funding row.');
    return row.data;
  }

  /** Fetch public assistance funded project details. */
  fetchPaProjects(
    opts: OpenFemaQueryOptions,
    ctx: Context,
    signal?: AbortSignal,
  ): Promise<DatasetPage<RawPaProject>> {
    return this.request<RawPaProject>('PublicAssistanceFundedProjectsDetails', 2, opts, ctx, {
      signal,
    });
  }

  /** Fetch recipient names under the caller's shared lookup deadline. */
  fetchPaApplicants(
    opts: OpenFemaQueryOptions,
    ctx: Context,
    signal: AbortSignal,
  ): Promise<DatasetPage<RawPaApplicant>> {
    return this.request<RawPaApplicant>('PublicAssistanceApplicants', 1, opts, ctx, {
      signal,
      requireRows: true,
    });
  }

  /** Fetch housing assistance — owners or renters. */
  fetchHousingAssistance(
    dataset: 'HousingAssistanceOwners' | 'HousingAssistanceRenters',
    opts: OpenFemaQueryOptions,
    ctx: Context,
    signal?: AbortSignal,
  ): Promise<DatasetPage<RawHousingAssistance>> {
    return this.request<RawHousingAssistance>(dataset, 2, opts, ctx, { signal });
  }

  /** Fetch NFIP redacted claims (`NfipClaims` v3). */
  fetchNfipClaims(
    opts: OpenFemaQueryOptions,
    ctx: Context,
    signal?: AbortSignal,
  ): Promise<DatasetPage<RawNfipClaim>> {
    return this.request<RawNfipClaim>('NfipClaims', 3, opts, ctx, { signal });
  }

  /** One count-only NFIP exchange, without retries, under a two-second body-inclusive deadline. */
  async countNfipMissingCounty(filter: string, ctx: Context, signal: AbortSignal): Promise<number> {
    const page = await this.exchange<RawNfipClaim>(
      'NfipClaims',
      3,
      { filter, top: 1, select: 'countyCode' },
      ctx,
      {
        signal: AbortSignal.any([ctx.signal, signal]),
        timeoutMs: Math.min(2000, this.timeoutMs),
        missing: notAtOpenFema,
        requireCount: 'coverage',
      },
    );
    return page.count;
  }

  /**
   * Resolve a dataset's API version from the catalog, by `webService` path segment or catalog
   * `name`; an unlisted name is `unknown_dataset`.
   */
  private async resolveVersion(
    dataset: string,
    ctx: Context,
    signal: AbortSignal,
  ): Promise<number> {
    let versions: ReadonlyMap<string, number>;
    // Stop waiting without cancelling the catalog refresh shared with other callers.
    const cancelled = Promise.withResolvers<never>();
    const abort = () => cancelled.reject(signal.reason);
    try {
      signal.throwIfAborted();
      signal.addEventListener('abort', abort, { once: true });
      versions = await Promise.race([this.datasetVersions(ctx), cancelled.promise]);
    } catch (error) {
      ctx.signal.throwIfAborted();
      throw serviceUnavailable(
        `The OpenFEMA dataset catalog could not be read, so the API version for "${dataset}" is unknown.`,
        { reason: 'catalog_unavailable', dataset, ...ctx.recoveryFor('catalog_unavailable') },
        { cause: error },
      );
    } finally {
      signal.removeEventListener('abort', abort);
    }
    const version = versions.get(dataset);
    if (version !== undefined) return version;
    const lower = dataset.toLowerCase();
    const suggestion = [...versions.keys()].find((name) => name.toLowerCase() === lower);
    throw unknownDataset(
      dataset,
      ctx,
      suggestion
        ? `is not in the OpenFEMA dataset catalog. Did you mean "${suggestion}"? Names are case-sensitive.`
        : 'is not in the OpenFEMA dataset catalog. Names are case-sensitive (e.g., NfipClaims, DisasterDeclarationsSummaries).',
    );
  }

  /** The cached catalog map, refreshed when stale; concurrent callers share one in-flight refresh. */
  private datasetVersions(ctx: Context): Promise<ReadonlyMap<string, number>> {
    if (this.catalog && Date.now() < this.catalog.expiresAt) {
      return Promise.resolve(this.catalog.versions);
    }
    this.catalogRefresh ??= this.refreshCatalog(ctx).finally(() => {
      this.catalogRefresh = undefined;
    });
    return this.catalogRefresh;
  }

  /**
   * One catalog request — no retries, and not bound to any one caller's cancellation,
   * since other callers may be awaiting it. A failure falls back to the previous map
   * (retried after a short backoff) and rethrows only when no map exists yet.
   */
  private async refreshCatalog(ctx: Context): Promise<ReadonlyMap<string, number>> {
    try {
      const { rows } = await this.exchange<OpenFemaCatalogRow>(
        CATALOG_DATASET,
        CATALOG_VERSION,
        { select: 'name,version,webService,dataDictionary', top: 1000 },
        ctx,
        { timeoutMs: this.timeoutMs, missing: notAtOpenFema },
      );
      const { versions, catalogNames } = buildCatalogIndex(rows);
      if (versions.size === 0) {
        throw serviceUnavailable('The OpenFEMA dataset catalog listed no usable datasets.');
      }
      if (!versions.has(CATALOG_DATASET)) versions.set(CATALOG_DATASET, CATALOG_VERSION);
      if (!catalogNames.has(CATALOG_DATASET)) {
        catalogNames.set(CATALOG_DATASET, catalogNames.get('DataSets') ?? 'DataSets');
      }
      this.catalog = {
        versions,
        catalogNames,
        pages: buildPageMap(rows),
        fields: new Map(),
        expiresAt: Date.now() + CATALOG_TTL_MS,
      };
      ctx.log.debug('OpenFEMA dataset catalog refreshed', { datasets: versions.size });
      return versions;
    } catch (error) {
      if (!this.catalog) throw error;
      this.catalog = { ...this.catalog, expiresAt: Date.now() + CATALOG_RETRY_MS };
      ctx.log.warning('OpenFEMA dataset catalog refresh failed; reusing the previous catalog', {
        error: error instanceof Error ? error.message : String(error),
      });
      return this.catalog.versions;
    }
  }

  /**
   * Best-effort lookup of a dataset version's top-level row keys via a 1-row sample
   * (`GET /v<version>/<dataset>?%24top=1`, omitting `$inlinecount`) after an unknown-field 400.
   * One non-retried exchange capped at 2,000 ms (and any remaining call deadline), never shared
   * across callers' abort signals; caches only settled non-empty sorted key lists per
   * `(catalogName, version)` on the current catalog epoch and degrades to `undefined` on any
   * upstream failure, empty result, or non-object row while rethrowing caller cancellation.
   */
  private async lookupDatasetFields(
    dataset: string,
    version: number,
    ctx: Context,
    remainingMs: number | undefined,
  ): Promise<readonly string[] | undefined> {
    if (ctx.signal.aborted) {
      throw cancelError(ctx.signal.reason);
    }
    const catalog = this.catalog;
    const catalogName = catalog?.catalogNames.get(dataset) ?? dataset;
    const cacheKey = `${catalogName}:${version}`;
    const cached = catalog?.fields.get(cacheKey);
    if (cached) return cached;

    const timeoutMs = Math.min(FIELD_LOOKUP_TIMEOUT_MS, this.timeoutMs, remainingMs ?? Infinity);
    if (timeoutMs <= 1) return undefined;

    try {
      const { rows } = await this.exchange<unknown>(
        dataset,
        version,
        { top: 1, inlinecount: false },
        ctx,
        {
          signal: ctx.signal,
          timeoutMs,
          missing: notAtOpenFema,
          requireRows: true,
        },
      );
      if (ctx.signal.aborted) {
        throw cancelError(ctx.signal.reason);
      }
      const sample = rows[0];
      if (!isRecord(sample)) return undefined;
      const fields = Object.keys(sample)
        .filter((key) => key.trim().length > 0)
        .sort();
      if (fields.length === 0) return undefined;
      if (catalog && this.catalog === catalog) catalog.fields.set(cacheKey, fields);
      return fields;
    } catch (error) {
      if (ctx.signal.aborted) {
        throw cancelError(ctx.signal.reason, error);
      }
      ctx.log.debug('OpenFEMA sample-row field lookup skipped after error', {
        dataset: catalogName,
        apiVersion: version,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * Fetch one page of `entity` at `version`, retrying transient failures within the request
   * budget — the configured timeout, or `deadlineMs` when shorter. `missing` builds the error
   * for an endpoint OpenFEMA answers with its 404 page. `signal` aborts the request and its
   * retries like the request context's own signal does.
   */
  private request<T>(
    entity: string,
    version: number,
    opts: OpenFemaQueryOptions,
    ctx: Context,
    {
      missing = notAtOpenFema,
      deadlineMs = this.timeoutMs,
      signal,
      requireCount = false,
      requireRows = false,
    }: {
      missing?: MissingEndpoint;
      deadlineMs?: number | undefined;
      signal?: AbortSignal | undefined;
      requireCount?: boolean;
      requireRows?: boolean;
    },
  ): Promise<DatasetPage<T>> {
    const queryParts = buildODataQueryParts(opts);
    return withRetry(
      async ({ signal, remainingMs }) => {
        try {
          return await this.exchange<T>(entity, version, opts, ctx, {
            signal,
            timeoutMs: Math.min(this.timeoutMs, remainingMs),
            missing,
            query: queryParts.join('&'),
            ...(requireCount && { requireCount: 'dataset' }),
            requireRows,
          });
        } catch (error) {
          const status = error instanceof McpError ? error.data?.status : undefined;
          if (typeof status === 'number' && status >= 500 && status < 600) {
            // Rotate encoded parts intact; only an HTTP server failure changes the URL.
            const first = queryParts.shift();
            if (first !== undefined) queryParts.push(first);
          }
          throw error;
        }
      },
      {
        operation: `OpenFemaService.request(${entity} v${version})`,
        context: ctx,
        baseDelayMs: 1000,
        signal: signal ? AbortSignal.any([ctx.signal, signal]) : ctx.signal,
        deadlineMs: Math.min(this.timeoutMs, deadlineMs),
      },
    ).catch((error: unknown) => {
      if (
        ctx.signal.aborted ||
        !(error instanceof McpError) ||
        error.code !== JsonRpcErrorCode.Timeout
      )
        throw error;
      /**
       * Exhausted HTTP timeouts expose the retry operation in data and a URL in the message.
       * Use the tool's guidance even when the HTTP status carries no deadline reason.
       */
      const operation = `OpenFEMA ${entity} v${version}`;
      throw timeout(
        `The ${operation} read timed out.`,
        {
          ...error.data,
          ...(error.data?.operation !== undefined && { operation }),
          dataset: entity,
          ...ctx.recoveryFor('retry_deadline_exceeded'),
        },
        { cause: error },
      );
    });
  }

  /** One HTTP exchange: fetch, classify OpenFEMA error shapes, and parse the envelope. */
  private async exchange<T>(
    entity: string,
    version: number,
    opts: OpenFemaQueryOptions,
    ctx: Context,
    {
      signal,
      timeoutMs,
      missing,
      query = buildODataQueryParts(opts).join('&'),
      requireCount,
      requireRows = false,
    }: {
      signal?: AbortSignal;
      timeoutMs: number;
      missing: MissingEndpoint;
      query?: string;
      requireCount?: 'dataset' | 'coverage';
      requireRows?: boolean;
    },
  ): Promise<DatasetPage<T>> {
    const url = query
      ? `${this.apiRoot}/v${version}/${entity}?${query}`
      : `${this.apiRoot}/v${version}/${entity}`;
    let response: Response;
    try {
      response = await fetchWithTimeout(url, timeoutMs, ctx, {
        ...(signal ? { signal } : {}),
        expectedStatuses: [400, 404],
        errorHeaders: ['content-type'],
      });
    } catch (error) {
      if (!(error instanceof McpError)) throw error;
      const status = error.data?.status;
      const body = typeof error.data?.body === 'string' ? error.data.body : '';
      const headers = error.data?.headers as Record<string, string> | undefined;
      if (
        status === 404 ||
        (status === 400 && (headers?.['content-type']?.includes('html') || isHtmlResponse(body)))
      ) {
        if (status === 400 && url.length > LONG_URL) throw requestTooLong(url.length, ctx, error);
        throw missing(entity, ctx);
      }
      if (status === 400) {
        let parsed: OpenFemaErrorResponse | undefined;
        try {
          parsed = JSON.parse(body) as OpenFemaErrorResponse;
        } catch {
          /* Non-JSON errors retain the framework classification. */
        }
        const detail = parsed?.error?.[0];
        if (detail) {
          const { reason, message, unknownField } = classifyODataError(detail, opts, entity);
          const classified = validationError(
            message,
            {
              reason,
              ...(detail.code ? { code: detail.code } : {}),
              ...ctx.recoveryFor(reason),
            },
            { cause: error },
          );
          if (unknownField) unknownFieldErrors.set(classified, unknownField);
          throw classified;
        }
      }
      throw error;
    }

    const text = await response.text();
    if (response.headers.get('content-type')?.includes('html') || isHtmlResponse(text)) {
      throw missing(entity, ctx);
    }

    let envelope: OpenFemaEnvelope;
    try {
      envelope = JSON.parse(text) as OpenFemaEnvelope;
    } catch {
      throw serviceUnavailable('OpenFEMA returned non-JSON response — possible upstream error.', {
        dataset: entity,
      });
    }

    if (
      requireCount &&
      (!envelope ||
        typeof envelope !== 'object' ||
        !Number.isSafeInteger(envelope.metadata?.count) ||
        (envelope.metadata?.count ?? -1) < 0)
    ) {
      throw serviceUnavailable(
        requireCount === 'dataset'
          ? `OpenFEMA did not return a usable record count for ${entity}.`
          : 'OpenFEMA did not return a usable NFIP coverage count.',
        { dataset: entity, retryable: false },
      );
    }
    // Data array is keyed by the entity name (e.g. "DisasterDeclarationsSummaries")
    if (requireRows && !Array.isArray(envelope?.[entity])) {
      throw serviceUnavailable('OpenFEMA did not return a dataset rows array.', {
        dataset: entity,
        retryable: false,
      });
    }
    const rows = (envelope[entity] as T[] | undefined) ?? [];
    // count is in envelope.metadata.count when $inlinecount=allpages is sent
    const count =
      typeof envelope.metadata?.count === 'number' ? envelope.metadata.count : rows.length;
    const deprecation = readDeprecation(envelope.metadata?.DeprecationInformation);

    ctx.log.debug('OpenFEMA fetch complete', {
      dataset: entity,
      apiVersion: version,
      count,
      rows: rows.length,
      ...(deprecation?.date ? { deprecationDate: deprecation.date } : {}),
    });
    return { rows, count, ...(deprecation ? { deprecation } : {}) };
  }
}

// --- Init/accessor pattern ---

let _service: OpenFemaService | undefined;

export function initOpenFemaService(config: AppConfig, storage: StorageService): void {
  _service = new OpenFemaService(config, storage);
}

export function getOpenFemaService(): OpenFemaService {
  if (!_service) {
    throw new Error('OpenFemaService not initialized — call initOpenFemaService() in setup()');
  }
  return _service;
}
