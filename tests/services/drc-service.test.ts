/**
 * @fileoverview Tests for DrcService at the network boundary — FEMA DRC MapServer Layer 0
 * URL composition, BoundedCache snapshot caching, TTL expiry, single-flight sharing,
 * exceededTransferLimit overflow fallback, ArcGIS HTTP 200 error & schema classification,
 * non-retried timeout capping, per-caller cancellation isolation, and sparse normalization.
 * Fixtures are captured directly from the live FEMA DRC MapServer Layer 0 API.
 * @module tests/services/drc-service.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import * as serverConfig from '@/config/server-config.js';
import {
  DrcService,
  getDrcService,
  initDrcService,
  resetDrcService,
} from '@/services/drc/drc-service.js';

const DRC_ORIGIN = 'https://gis.fema.gov';
const DRC_PATH = '/arcgis/rest/services/FEMA/DRC/MapServer/0/query';

const EXPECTED_OUT_FIELDS = [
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
  'sunday_open_tm',
  'sunday_close_tm',
  'monday_open_tm',
  'monday_close_tm',
  'tuesday_open_tm',
  'tuesday_close_tm',
  'wednesday_open_tm',
  'wednesday_close_tm',
  'thursday_open_tm',
  'thursday_close_tm',
  'friday_open_tm',
  'friday_close_tm',
  'saturday_open_tm',
  'saturday_close_tm',
  'notes',
  'last_report_date',
];

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json;charset=UTF-8', ...headers },
  });
}

function htmlResponse(status = 200, body = '<!DOCTYPE html><html><body>Maintenance</body></html>') {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function calledUrls(mock: Mock): string[] {
  return mock.mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input)));
}

async function expectMcpRejection(promise: Promise<unknown>): Promise<McpError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(McpError);
    return error as McpError;
  }
  throw new Error('Expected promise to reject with McpError');
}

// --- Live-captured FEMA DRC MapServer Layer 0 fixtures (2026-12-28) ---

const LIVE_LAS_PALMAS_4935 = {
  attributes: {
    drc_id: 51655.0,
    primary_disaster: 4935,
    secondary_disaster: null,
    drc_name: 'Las Palmas Branch Library',
    drc_type_cd: 'DRC',
    drc_type_desc: 'Disaster Recovery Center',
    street_1: '515 Castroville Rd',
    street_2: null,
    city: 'SAN ANTONIO',
    county_parish: 'BEXAR',
    state: 'TX',
    zip: '78237',
    latitude: 29.418088,
    longitude: -98.549615,
    status: 'Open',
    actual_open_date: 1794286800000,
    planned_close_date: null,
    temp_close_start_dt: null,
    temp_close_end_dt: null,
    sunday_open_tm: null,
    sunday_close_tm: null,
    monday_open_tm: '12:30',
    monday_close_tm: '19:30',
    tuesday_open_tm: '12:30',
    tuesday_close_tm: '19:30',
    wednesday_open_tm: null,
    wednesday_close_tm: null,
    thursday_open_tm: null,
    thursday_close_tm: null,
    friday_open_tm: null,
    friday_close_tm: null,
    saturday_open_tm: null,
    saturday_close_tm: null,
    notes: 'DRC 2 Las Palmas Library will be closing on the 29th of December. \r\n',
    last_report_date: 1798500402000,
  },
};

const LIVE_CALVARY_4935 = {
  attributes: {
    drc_id: 51654.0,
    primary_disaster: 4935,
    secondary_disaster: null,
    drc_name: 'Calvary Temple Church',
    drc_type_cd: 'DRC',
    drc_type_desc: 'Disaster Recovery Center',
    street_1: '3000 TX-534 Loop',
    street_2: null,
    city: 'KERRVILLE',
    county_parish: 'KERR',
    state: 'TX',
    zip: '78028',
    latitude: 30.049535,
    longitude: -99.111037,
    status: 'Open',
    actual_open_date: 1794286800000,
    planned_close_date: null,
    temp_close_start_dt: 1798088460000,
    temp_close_end_dt: 1798290000000,
    sunday_open_tm: null,
    sunday_close_tm: null,
    monday_open_tm: '08:00',
    monday_close_tm: '18:00',
    tuesday_open_tm: '08:00',
    tuesday_close_tm: '18:00',
    wednesday_open_tm: '08:00',
    wednesday_close_tm: '18:00',
    thursday_open_tm: '08:00',
    thursday_close_tm: '18:00',
    friday_open_tm: '08:00',
    friday_close_tm: '18:00',
    saturday_open_tm: '08:00',
    saturday_close_tm: '18:00',
    notes:
      'Hours of Operation \r\nMonday - Saturday 8:00 am - 6:00 pm \r\nSunday - Closed\r\nHoliday Hours:  Closed December 24-25; Open December 26, 8:00 AM - 6:00 PM; Closed December 27, 2026; Resume regular operating hours on Monday, December 28, 2026',
    last_report_date: 1797895485000,
  },
};

const LIVE_COCOA_SHARED_4956_4957 = {
  attributes: {
    drc_id: 51671.0,
    primary_disaster: 4956,
    secondary_disaster: 4957,
    drc_name: 'UF/IFAS Extension Brevard County (MARC)',
    drc_type_cd: 'DRC',
    drc_type_desc: 'Disaster Recovery Center',
    street_1: '3695 Lake Dr',
    street_2: null,
    city: 'COCOA',
    county_parish: 'BREVARD',
    state: 'FL',
    zip: '32926',
    latitude: 28.359486,
    longitude: -80.781396,
    status: 'Open',
    actual_open_date: 1796014800000,
    planned_close_date: 1800162000000,
    temp_close_start_dt: null,
    temp_close_end_dt: null,
    sunday_open_tm: '08:00',
    sunday_close_tm: '19:00',
    monday_open_tm: '08:00',
    monday_close_tm: '19:00',
    tuesday_open_tm: '08:00',
    tuesday_close_tm: '19:00',
    wednesday_open_tm: '08:00',
    wednesday_close_tm: '19:00',
    thursday_open_tm: '08:00',
    thursday_close_tm: '19:00',
    friday_open_tm: null,
    friday_close_tm: null,
    saturday_open_tm: '08:00',
    saturday_close_tm: '19:00',
    notes:
      'This center will be closed on New Years Day and will reopen on Saturday January 2 at 7:00 am.',
    last_report_date: 1798400571000,
  },
};

const LIVE_PALM_BAY_SHARED_4956_4957 = {
  attributes: {
    drc_id: 51672.0,
    primary_disaster: 4956,
    secondary_disaster: 4957,
    drc_name: 'Tony Rosa Community Center (MARC)',
    drc_type_cd: 'DRC',
    drc_type_desc: 'Disaster Recovery Center',
    street_1: '1502 Port Malabar Blvd NE',
    street_2: null,
    city: 'PALM BAY',
    county_parish: 'BREVARD',
    state: 'FL',
    zip: '32905',
    latitude: 28.017865,
    longitude: -80.605307,
    status: 'Open',
    actual_open_date: 1796014800000,
    planned_close_date: 1798693200000,
    temp_close_start_dt: null,
    temp_close_end_dt: null,
    sunday_open_tm: null,
    sunday_close_tm: null,
    monday_open_tm: '08:00',
    monday_close_tm: '19:00',
    tuesday_open_tm: '08:00',
    tuesday_close_tm: '19:00',
    wednesday_open_tm: '08:00',
    wednesday_close_tm: '19:00',
    thursday_open_tm: '08:00',
    thursday_close_tm: '19:00',
    friday_open_tm: null,
    friday_close_tm: null,
    saturday_open_tm: null,
    saturday_close_tm: null,
    notes: 'This center will be closed on New Years Day.',
    last_report_date: 1798486479000,
  },
};

const LIVE_DAYTONA_4957 = {
  attributes: {
    drc_id: 51688.0,
    primary_disaster: 4957,
    secondary_disaster: null,
    drc_name: 'John H. Dickerson Community Center (MARC)',
    drc_type_cd: 'DRC',
    drc_type_desc: 'Disaster Recovery Center',
    street_1: '307 S Martin Luther King Blvd',
    street_2: null,
    city: 'DAYTONA BEACH',
    county_parish: 'VOLUSIA',
    state: 'FL',
    zip: '32114',
    latitude: 29.20428,
    longitude: -81.026165,
    status: 'Open',
    actual_open_date: 1796965200000,
    planned_close_date: 1799384400000,
    temp_close_start_dt: null,
    temp_close_end_dt: null,
    sunday_open_tm: '07:00',
    sunday_close_tm: '19:00',
    monday_open_tm: '07:00',
    monday_close_tm: '19:00',
    tuesday_open_tm: '07:00',
    tuesday_close_tm: '19:00',
    wednesday_open_tm: '07:00',
    wednesday_close_tm: '19:00',
    thursday_open_tm: '07:00',
    thursday_close_tm: '19:00',
    friday_open_tm: null,
    friday_close_tm: null,
    saturday_open_tm: '07:00',
    saturday_close_tm: '19:00',
    notes:
      'This center will be closed on New Years Day and will reopen on Saturday January 2 at 7:00 am.',
    last_report_date: 1798400537000,
  },
};

const LIVE_SPOKANE_4959 = {
  attributes: {
    drc_id: 51686.0,
    primary_disaster: 4959,
    secondary_disaster: null,
    drc_name: 'North Town Mall',
    drc_type_cd: 'DRC',
    drc_type_desc: 'Disaster Recovery Center',
    street_1: '4750 N Division St',
    street_2: '2042',
    city: 'SPOKANE',
    county_parish: 'SPOKANE',
    state: 'WA',
    zip: '99207',
    latitude: 47.702511,
    longitude: -117.408577,
    status: 'Open',
    actual_open_date: 1796792400000,
    planned_close_date: null,
    temp_close_start_dt: null,
    temp_close_end_dt: null,
    sunday_open_tm: null,
    sunday_close_tm: null,
    monday_open_tm: '09:30',
    monday_close_tm: '18:00',
    tuesday_open_tm: '09:30',
    tuesday_close_tm: '18:00',
    wednesday_open_tm: '09:30',
    wednesday_close_tm: '18:00',
    thursday_open_tm: '09:30',
    thursday_close_tm: '18:00',
    friday_open_tm: '09:30',
    friday_close_tm: '18:00',
    saturday_open_tm: '11:00',
    saturday_close_tm: '16:00',
    notes: null,
    last_report_date: 1798500989000,
  },
};

const LIVE_SNAPSHOT = {
  features: [
    // Deliberately unordered to prove deterministic drc_id ASC sorting
    LIVE_DAYTONA_4957,
    LIVE_LAS_PALMAS_4935,
    LIVE_PALM_BAY_SHARED_4956_4957,
    LIVE_CALVARY_4935,
    LIVE_SPOKANE_4959,
    LIVE_COCOA_SHARED_4956_4957,
  ],
};

let fetchMock: Mock;
let svc: DrcService;

beforeEach(() => {
  fetchMock = vi.fn().mockRejectedValue(new Error('unmocked fetch'));
  vi.stubGlobal('fetch', fetchMock);
  svc = new DrcService({} as AppConfig);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetDrcService();
});

describe('singleton lifecycle', () => {
  it('throws before initialization and returns the initialized instance afterward', () => {
    resetDrcService();
    expect(() => getDrcService()).toThrow(/initDrcService/);
    initDrcService({} as AppConfig);
    expect(getDrcService()).toBeInstanceOf(DrcService);
    resetDrcService();
    expect(() => getDrcService()).toThrow(/initDrcService/);
  });
});

describe('Layer 0 query construction and live-fixture normalization', () => {
  it('builds the exact Layer 0 snapshot query and indexes primary + secondary disasters in drc_id ASC order', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(LIVE_SNAPSHOT));

    const dr4957 = await svc.getOpenCentersForDisaster(4957, createMockContext());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(calledUrls(fetchMock)[0] ?? '');
    expect(url.origin).toBe(DRC_ORIGIN);
    expect(url.pathname).toBe(DRC_PATH);
    expect(url.searchParams.get('where')).toBe('1=1');
    expect(url.searchParams.get('returnGeometry')).toBe('false');
    expect(url.searchParams.get('orderByFields')).toBe('drc_id ASC');
    expect(url.searchParams.get('f')).toBe('json');
    expect(url.searchParams.get('outFields')?.split(',')).toEqual(EXPECTED_OUT_FIELDS);

    expect(dr4957.map((c) => c.drc_id)).toEqual([51671, 51672, 51688]);
    expect(dr4957[0]).toEqual({
      drc_id: 51671,
      name: 'UF/IFAS Extension Brevard County (MARC)',
      drc_type: 'Disaster Recovery Center',
      primary_disaster: 4956,
      secondary_disaster: 4957,
      street_1: '3695 Lake Dr',
      city: 'COCOA',
      county: 'BREVARD',
      state: 'FL',
      zip: '32926',
      latitude: 28.359486,
      longitude: -80.781396,
      status: 'Open',
      hours: [
        { day: 'sunday', open: '08:00', close: '19:00' },
        { day: 'monday', open: '08:00', close: '19:00' },
        { day: 'tuesday', open: '08:00', close: '19:00' },
        { day: 'wednesday', open: '08:00', close: '19:00' },
        { day: 'thursday', open: '08:00', close: '19:00' },
        { day: 'saturday', open: '08:00', close: '19:00' },
      ],
      actual_open_date: new Date(1796014800000).toISOString(),
      planned_close_date: new Date(1800162000000).toISOString(),
      notes:
        'This center will be closed on New Years Day and will reopen on Saturday January 2 at 7:00 am.',
      last_report_date: new Date(1798400571000).toISOString(),
    });

    // Primary disaster 4956 sees the same shared centers from the cached snapshot with 0 new fetches
    const dr4956 = await svc.getOpenCentersForDisaster(4956, createMockContext());
    expect(dr4956.map((c) => c.drc_id)).toEqual([51671, 51672]);

    // DR-4935 preserves verbatim multiline and trailing-whitespace notes + temp_close_* ISO UTC dates
    const dr4935 = await svc.getOpenCentersForDisaster(4935, createMockContext());
    expect(dr4935.map((c) => c.drc_id)).toEqual([51654, 51655]);
    expect(dr4935[0]).toMatchObject({
      drc_id: 51654,
      name: 'Calvary Temple Church',
      temp_close_start_date: new Date(1798088460000).toISOString(),
      temp_close_end_date: new Date(1798290000000).toISOString(),
      notes: LIVE_CALVARY_4935.attributes.notes,
    });
    expect(dr4935[1]).toMatchObject({
      drc_id: 51655,
      name: 'Las Palmas Branch Library',
      street_1: '515 Castroville Rd',
      notes: 'DRC 2 Las Palmas Library will be closing on the 29th of December. \r\n',
    });

    // DR-4959 keeps street_2 and omits null notes
    const dr4959 = await svc.getOpenCentersForDisaster(4959, createMockContext());
    expect(dr4959).toHaveLength(1);
    expect(dr4959[0]?.street_2).toBe('2042');
    expect(dr4959[0]).not.toHaveProperty('notes');

    // Disaster with zero open centers resolves from cache as []
    const dr4332 = await svc.getOpenCentersForDisaster(4332, createMockContext());
    expect(dr4332).toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deduplicates when primary_disaster equals secondary_disaster and normalizes sparse rows honestly', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        features: [
          {
            attributes: {
              // Sparse: only required name + primary_disaster + same secondary_disaster; everything else omitted
              primary_disaster: 4999,
              secondary_disaster: 4999,
              drc_name: 'Sparse Pop-Up Center',
            },
          },
          {
            attributes: {
              drc_id: 100,
              primary_disaster: 4999,
              drc_name: 'Partial Hours & Code Fallback',
              drc_type_cd: 'MDRC',
              drc_type_desc: '   ',
              monday_open_tm: '08:00',
              monday_close_tm: null,
              wednesday_open_tm: '   ',
              wednesday_close_tm: '17:30',
              friday_open_tm: ' ',
              friday_close_tm: '',
              notes: '   \r\n\t  ',
            },
          },
          {
            attributes: {
              drc_id: 101,
              primary_disaster: 4999,
              drc_name: 'Edge-Spaced Note Center',
              notes: '  Leading and trailing spaces  ',
            },
          },
          {
            // Missing drc_name — skipped cleanly without breaking sibling rows
            attributes: {
              drc_id: 102,
              primary_disaster: 4999,
              drc_name: '   ',
            },
          },
        ],
      }),
    );

    const centers = await svc.getOpenCentersForDisaster(4999, createMockContext());
    expect(centers).toHaveLength(3);
    // Centers with drc_id come first in ascending order, center without drc_id last
    expect(centers.map((c) => c.name)).toEqual([
      'Partial Hours & Code Fallback',
      'Edge-Spaced Note Center',
      'Sparse Pop-Up Center',
    ]);

    expect(centers[0]).toEqual({
      drc_id: 100,
      name: 'Partial Hours & Code Fallback',
      drc_type: 'MDRC',
      primary_disaster: 4999,
      hours: [
        { day: 'monday', open: '08:00', close: null },
        { day: 'wednesday', open: null, close: '17:30' },
      ],
    });
    expect(centers[0]).not.toHaveProperty('notes');

    expect(centers[1]).toEqual({
      drc_id: 101,
      name: 'Edge-Spaced Note Center',
      primary_disaster: 4999,
      hours: [],
      notes: '  Leading and trailing spaces  ',
    });

    expect(centers[2]).toEqual({
      name: 'Sparse Pop-Up Center',
      primary_disaster: 4999,
      secondary_disaster: 4999,
      hours: [],
    });
  });

  it('rejects non-positive or non-integer disaster numbers with RangeError before fetching', async () => {
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(svc.getOpenCentersForDisaster(invalid, createMockContext())).rejects.toThrow(
        RangeError,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('BoundedCache TTL, single-flight sharing, and uncached failures', () => {
  it('reuses cached snapshot for 10 minutes and reloads once the TTL expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T20:00:00.000Z'));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ features: [LIVE_DAYTONA_4957] }))
      .mockResolvedValueOnce(
        jsonResponse({ features: [LIVE_DAYTONA_4957, LIVE_COCOA_SHARED_4956_4957] }),
      );

    const first = await svc.getOpenCentersForDisaster(4957, createMockContext());
    expect(first.map((c) => c.drc_id)).toEqual([51688]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
    const cached = await svc.getOpenCentersForDisaster(4957, createMockContext());
    expect(cached.map((c) => c.drc_id)).toEqual([51688]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    const refreshed = await svc.getOpenCentersForDisaster(4957, createMockContext());
    expect(refreshed.map((c) => c.drc_id)).toEqual([51671, 51688]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight snapshot fetch across concurrent cold callers', async () => {
    const gate = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(gate.promise);

    const p4935 = svc.getOpenCentersForDisaster(4935, createMockContext());
    const p4957 = svc.getOpenCentersForDisaster(4957, createMockContext());
    const p4959 = svc.getOpenCentersForDisaster(4959, createMockContext());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    gate.resolve(jsonResponse(LIVE_SNAPSHOT));

    const [r4935, r4957, r4959] = await Promise.all([p4935, p4957, p4959]);
    expect(r4935.map((c) => c.drc_id)).toEqual([51654, 51655]);
    expect(r4957.map((c) => c.drc_id)).toEqual([51671, 51672, 51688]);
    expect(r4959.map((c) => c.drc_id)).toEqual([51686]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not cache failed loads — a subsequent caller retries upstream', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('upstream error', { status: 503 }))
      .mockResolvedValueOnce(jsonResponse({ features: [LIVE_DAYTONA_4957] }));

    const err = await expectMcpRejection(svc.getOpenCentersForDisaster(4957, createMockContext()));
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const recovered = await svc.getOpenCentersForDisaster(4957, createMockContext());
    expect(recovered.map((c) => c.drc_id)).toEqual([51688]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('exceededTransferLimit overflow handling', () => {
  it('caches the overflow marker for the TTL and queries per-disaster without re-fetching where=1=1', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T20:00:00.000Z'));

    fetchMock.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const where = url.searchParams.get('where');
      if (where === '1=1') {
        return jsonResponse({
          features: [LIVE_CALVARY_4935],
          exceededTransferLimit: true,
        });
      }
      if (where === 'primary_disaster=4935 OR secondary_disaster=4935') {
        return jsonResponse({ features: [LIVE_CALVARY_4935, LIVE_LAS_PALMAS_4935] });
      }
      if (where === 'primary_disaster=4957 OR secondary_disaster=4957') {
        return jsonResponse({
          features: [LIVE_DAYTONA_4957, LIVE_COCOA_SHARED_4956_4957],
        });
      }
      throw new Error(`Unexpected where clause: ${where}`);
    });

    // Call 1: snapshot hits exceededTransferLimit -> per-disaster query for 4935
    const r4935 = await svc.getOpenCentersForDisaster(4935, createMockContext());
    expect(r4935.map((c) => c.drc_id)).toEqual([51654, 51655]);
    expect(calledUrls(fetchMock).map((u) => new URL(u).searchParams.get('where'))).toEqual([
      '1=1',
      'primary_disaster=4935 OR secondary_disaster=4935',
    ]);

    // Call 2: repeat 4935 hits cached overflow marker + cached per-disaster entry (0 new fetches)
    const r4935Repeat = await svc.getOpenCentersForDisaster(4935, createMockContext());
    expect(r4935Repeat.map((c) => c.drc_id)).toEqual([51654, 51655]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Call 3: different disaster 4957 skips where=1=1 and queries only 4957
    const r4957 = await svc.getOpenCentersForDisaster(4957, createMockContext());
    expect(r4957.map((c) => c.drc_id)).toEqual([51671, 51688]);
    expect(calledUrls(fetchMock).map((u) => new URL(u).searchParams.get('where'))).toEqual([
      '1=1',
      'primary_disaster=4935 OR secondary_disaster=4935',
      'primary_disaster=4957 OR secondary_disaster=4957',
    ]);
    // Verify per-disaster fallback sends the exact same query parameters
    const fallbackUrl = new URL(calledUrls(fetchMock)[2] ?? '');
    expect(fallbackUrl.searchParams.get('returnGeometry')).toBe('false');
    expect(fallbackUrl.searchParams.get('orderByFields')).toBe('drc_id ASC');
    expect(fallbackUrl.searchParams.get('f')).toBe('json');
    expect(fallbackUrl.searchParams.get('outFields')?.split(',')).toEqual(EXPECTED_OUT_FIELDS);

    // After TTL expires, snapshot is probed again; once exceededTransferLimit clears, resumes snapshot mode
    fetchMock.mockResolvedValueOnce(jsonResponse(LIVE_SNAPSHOT));
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    const recovered = await svc.getOpenCentersForDisaster(4959, createMockContext());
    expect(recovered.map((c) => c.drc_id)).toEqual([51686]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(new URL(calledUrls(fetchMock)[3] ?? '').searchParams.get('where')).toBe('1=1');
  });

  it('does not cache a failed per-disaster fallback while keeping the overflow marker cached', async () => {
    let perDisasterAttempts = 0;
    fetchMock.mockImplementation(async (input) => {
      const where = new URL(input instanceof Request ? input.url : String(input)).searchParams.get(
        'where',
      );
      if (where === '1=1') {
        return jsonResponse({ features: [], exceededTransferLimit: true });
      }
      perDisasterAttempts++;
      if (perDisasterAttempts === 1) {
        return new Response('temporary error', { status: 503 });
      }
      return jsonResponse({ features: [LIVE_DAYTONA_4957] });
    });

    await expectMcpRejection(svc.getOpenCentersForDisaster(4957, createMockContext()));
    const second = await svc.getOpenCentersForDisaster(4957, createMockContext());
    expect(second.map((c) => c.drc_id)).toEqual([51688]);
    expect(calledUrls(fetchMock).map((u) => new URL(u).searchParams.get('where'))).toEqual([
      '1=1',
      'primary_disaster=4957 OR secondary_disaster=4957',
      'primary_disaster=4957 OR secondary_disaster=4957',
    ]);
  });

  it('shares one in-flight per-disaster fallback fetch across concurrent callers in overflow mode', async () => {
    const perDisasterGate = Promise.withResolvers<Response>();
    fetchMock.mockImplementation((input) => {
      const where = new URL(input instanceof Request ? input.url : String(input)).searchParams.get(
        'where',
      );
      if (where === '1=1') {
        return Promise.resolve(jsonResponse({ features: [], exceededTransferLimit: true }));
      }
      if (where === 'primary_disaster=4957 OR secondary_disaster=4957') {
        return perDisasterGate.promise;
      }
      throw new Error(`Unexpected where clause: ${where}`);
    });

    const p1 = svc.getOpenCentersForDisaster(4957, createMockContext());
    const p2 = svc.getOpenCentersForDisaster(4957, createMockContext());

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    perDisasterGate.resolve(
      jsonResponse({ features: [LIVE_DAYTONA_4957, LIVE_COCOA_SHARED_4956_4957] }),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.map((c) => c.drc_id)).toEqual([51671, 51688]);
    expect(r2.map((c) => c.drc_id)).toEqual([51671, 51688]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('ArcGIS error classification and non-retried timeout cap', () => {
  it.each([
    [
      'HTTP 200 bad field error',
      { error: { code: 400, message: 'Failed to execute query.', details: [] } },
      JsonRpcErrorCode.ServiceUnavailable,
      400,
    ],
    [
      'HTTP 200 bad SQL error',
      {
        error: {
          code: 400,
          extendedCode: -2147220985,
          message: 'Unable to complete operation.',
          details: [],
        },
      },
      JsonRpcErrorCode.ServiceUnavailable,
      400,
    ],
    [
      'HTTP 200 rate limit error',
      { error: { code: 429, message: 'Too many requests.' } },
      JsonRpcErrorCode.RateLimited,
      429,
    ],
    [
      'HTTP 200 timeout error',
      { error: { code: 504, message: 'Query timed out.' } },
      JsonRpcErrorCode.Timeout,
      504,
    ],
  ] as const)(
    'classifies ArcGIS %s as an operational McpError without retrying',
    async (_label, body, expectedCode, expectedArcgisCode) => {
      fetchMock.mockResolvedValueOnce(jsonResponse(body));
      const err = await expectMcpRejection(
        svc.getOpenCentersForDisaster(4935, createMockContext()),
      );
      expect(err.code).toBe(expectedCode);
      expect(err.data?.arcgisCode).toBe(expectedArcgisCode);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['HTTP 503', () => new Response('down', { status: 503 }), JsonRpcErrorCode.ServiceUnavailable],
    ['HTTP 429', () => new Response('slow down', { status: 429 }), JsonRpcErrorCode.RateLimited],
    ['HTTP 404', () => new Response('missing', { status: 404 }), JsonRpcErrorCode.NotFound],
    ['HTTP 200 HTML page', () => htmlResponse(200), JsonRpcErrorCode.ServiceUnavailable],
    [
      'HTTP 200 non-JSON',
      () => new Response('{not valid json', { status: 200 }),
      JsonRpcErrorCode.SerializationError,
    ],
    [
      'HTTP 200 missing features',
      () => jsonResponse({ ok: true }),
      JsonRpcErrorCode.SerializationError,
    ],
    [
      'HTTP 200 non-object payload',
      () => jsonResponse(['not', 'an', 'object']),
      JsonRpcErrorCode.SerializationError,
    ],
    [
      'HTTP 200 invalid attribute type',
      () => jsonResponse({ features: [{ attributes: { drc_id: 'not-a-number', drc_name: 'X' } }] }),
      JsonRpcErrorCode.SerializationError,
    ],
  ] as const)(
    'classifies %s as an operational McpError in one attempt',
    async (_label, buildResponse, expectedCode) => {
      fetchMock.mockResolvedValueOnce(buildResponse());
      const err = await expectMcpRejection(
        svc.getOpenCentersForDisaster(4935, createMockContext()),
      );
      expect(err.code).toBe(expectedCode);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('classifies network failures as ServiceUnavailable without retrying', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const err = await expectMcpRejection(svc.getOpenCentersForDisaster(4935, createMockContext()));
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['default 30s config caps DRC fetch at 5000ms', 30_000, 5_000],
    ['shorter config caps DRC fetch at requestTimeoutMs', 1_500, 1_500],
  ] as const)(
    'bounds each DRC fetch with one non-retried timeout: %s',
    async (_label, configuredMs, expectedTimeoutMs) => {
      vi.useFakeTimers();
      vi.spyOn(serverConfig, 'getServerConfig').mockReturnValue({
        ...serverConfig.getServerConfig(),
        requestTimeoutMs: configuredMs,
      });
      const boundedSvc = new DrcService({} as AppConfig);

      let streamAborted = false;
      fetchMock.mockImplementationOnce((_url, options: RequestInit) =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{'));
                options.signal?.addEventListener(
                  'abort',
                  () => {
                    streamAborted = true;
                    controller.error(options.signal?.reason);
                  },
                  { once: true },
                );
              },
            }),
          ),
        ),
      );

      let settled = false;
      const pending = expectMcpRejection(
        boundedSvc.getOpenCentersForDisaster(4935, createMockContext()),
      ).then((error) => {
        settled = true;
        return error;
      });

      await vi.advanceTimersByTimeAsync(expectedTimeoutMs - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(streamAborted).toBe(true);
      expect((await pending).code).toBe(JsonRpcErrorCode.Timeout);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );
});

describe('per-caller cancellation isolation and abort reason propagation', () => {
  it('isolates caller A cancellation from caller B sharing the in-flight load', async () => {
    const gate = Promise.withResolvers<Response>();
    let observedSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_url, options: RequestInit) => {
      observedSignal = options.signal ?? undefined;
      return gate.promise;
    });

    const controllerA = new AbortController();
    const controllerB = new AbortController();
    const cancelReason = new DOMException('Caller cancelled', 'AbortError');

    const callA = svc.getOpenCentersForDisaster(
      4935,
      createMockContext({ signal: controllerA.signal }),
    );
    const callB = svc.getOpenCentersForDisaster(
      4957,
      createMockContext({ signal: controllerB.signal }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    controllerA.abort(cancelReason);

    await expect(callA).rejects.toBe(cancelReason);
    // Sibling waiter keeps the shared upstream fetch alive
    expect(observedSignal?.aborted).toBe(false);

    gate.resolve(jsonResponse(LIVE_SNAPSHOT));
    const resultB = await callB;
    expect(resultB.map((c) => c.drc_id)).toEqual([51671, 51672, 51688]);

    // Snapshot is now cached for subsequent callers
    const resultC = await svc.getOpenCentersForDisaster(4935, createMockContext());
    expect(resultC.map((c) => c.drc_id)).toEqual([51654, 51655]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts the in-flight fetch with the exact caller reason when the sole caller cancels', async () => {
    let observedSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(
      (_url, options: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          observedSignal = options.signal ?? undefined;
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          });
        }),
    );

    const controller = new AbortController();
    const cancelReason = new DOMException('Caller cancelled', 'AbortError');
    const pending = svc.getOpenCentersForDisaster(
      4935,
      createMockContext({ signal: controller.signal }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    controller.abort(cancelReason);

    await expect(pending).rejects.toBe(cancelReason);
    expect(observedSignal?.aborted).toBe(true);
    expect(observedSignal?.reason).toBe(cancelReason);

    // Subsequent caller starts a fresh load and succeeds
    fetchMock.mockResolvedValueOnce(jsonResponse(LIVE_SNAPSHOT));
    const next = await svc.getOpenCentersForDisaster(4957, createMockContext());
    expect(next.map((c) => c.drc_id)).toEqual([51671, 51672, 51688]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects immediately with the caller abort reason and zero fetches when already aborted', async () => {
    const controller = new AbortController();
    const cancelReason = new DOMException('Caller cancelled', 'AbortError');
    controller.abort(cancelReason);

    await expect(
      svc.getOpenCentersForDisaster(4935, createMockContext({ signal: controller.signal })),
    ).rejects.toBe(cancelReason);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deep-clones cached centers so caller mutations do not corrupt snapshot or overflow caches', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(LIVE_SNAPSHOT));

    const first = await svc.getOpenCentersForDisaster(4935, createMockContext());
    const originalName = first[0]!.name;
    const originalHoursLen = first[0]!.hours.length;
    first[0]!.name = 'MUTATED';
    first[0]!.hours.push({ day: 'sunday', open: '00:00', close: '23:59' });
    first[0]!.hours[0]!.open = '99:99';

    const second = await svc.getOpenCentersForDisaster(4935, createMockContext());
    expect(second[0]!.name).toBe(originalName);
    expect(second[0]!.hours).toHaveLength(originalHoursLen);
    expect(second[0]!.hours[0]!.open).not.toBe('99:99');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Repeat the same isolation check for the exceededTransferLimit per-disaster cache path
    const overflowSvc = new DrcService({} as AppConfig);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ features: [LIVE_CALVARY_4935], exceededTransferLimit: true }),
      )
      .mockResolvedValueOnce(jsonResponse({ features: [LIVE_CALVARY_4935] }));

    const overflowFirst = await overflowSvc.getOpenCentersForDisaster(4935, createMockContext());
    overflowFirst[0]!.name = 'OVERFLOW_MUTATED';
    overflowFirst[0]!.hours.push({ day: 'sunday', open: '01:00', close: '02:00' });

    const overflowSecond = await overflowSvc.getOpenCentersForDisaster(4935, createMockContext());
    expect(overflowSecond[0]!.name).toBe(LIVE_CALVARY_4935.attributes.drc_name);
    expect(overflowSecond[0]!.hours).toHaveLength(overflowFirst[0]!.hours.length - 1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
