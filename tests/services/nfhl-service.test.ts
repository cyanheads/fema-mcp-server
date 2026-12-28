/**
 * @fileoverview Tests for NfhlService at the network boundary — Census Geocoder resolution,
 * FEMA NFHL ArcGIS identify URL composition, sentinel/date/numeric normalization, DFIRM_ID
 * joins, LOMR filtering, retry/deadline budgeting, and caller cancellation propagation.
 * Fixtures are captured directly from the live Census Geocoder and FEMA NFHL APIs.
 * @module tests/services/nfhl-service.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import * as serverConfig from '@/config/server-config.js';
import { femaGetFloodZone } from '@/mcp-server/tools/definitions/fema-get-flood-zone.tool.js';
import {
  getNfhlService,
  initNfhlService,
  NfhlService,
  resetNfhlService,
} from '@/services/nfhl/nfhl-service.js';

const CENSUS_ORIGIN = 'https://geocoding.geo.census.gov';
const CENSUS_PATH = '/geocoder/locations/onelineaddress';
const NFHL_ORIGIN = 'https://hazards.fema.gov';
const NFHL_PATH = '/arcgis/rest/services/public/NFHL/MapServer/identify';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json;charset=UTF-8', ...headers },
  });
}

function htmlResponse(status: number, body = '<html><body>Service Unavailable</body></html>') {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function isCensusUrl(raw: string): boolean {
  const parsed = new URL(raw);
  return parsed.origin === CENSUS_ORIGIN && parsed.pathname === CENSUS_PATH;
}

function isNfhlUrl(raw: string): boolean {
  const parsed = new URL(raw);
  return parsed.origin === NFHL_ORIGIN && parsed.pathname === NFHL_PATH;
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

// --- Real captured upstream payloads ---

const CENSUS_FORT_MYERS = {
  result: {
    addressMatches: [
      {
        coordinates: { x: -81.954871079739, y: 26.452677428794 },
        matchedAddress: '1000 ESTERO BLVD, FORT MYERS BEACH, FL, 33931',
      },
    ],
  },
};

const CENSUS_AMBIGUOUS_PENNSYLVANIA = {
  result: {
    addressMatches: [
      {
        coordinates: { x: -76.982767656962, y: 38.879386608942 },
        matchedAddress: '1600 PENNSYLVANIA AVE SE, WASHINGTON, DC, 20003',
      },
      {
        coordinates: { x: -77.035189204737, y: 38.898702605245 },
        matchedAddress: '1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500',
      },
    ],
  },
};

const CENSUS_AMBIGUOUS_MANY = {
  result: {
    addressMatches: [
      {
        coordinates: { x: -101.839371556436, y: 33.831892793389 },
        matchedAddress: '100 MAIN ST, ABERNATHY, TX, 79311',
      },
      {
        coordinates: { x: -99.891024388664, y: 32.341928235683 },
        matchedAddress: '100 MAIN ST, ABILENE, TX, 79606',
      },
      {
        coordinates: { x: -94.694119357488, y: 29.657823172976 },
        matchedAddress: '100 MAIN ST, ANAHUAC, TX, 77514',
      },
      {
        coordinates: { x: -94.915766877206, y: 33.580969790402 },
        matchedAddress: '100 MAIN ST, ANNONA, TX, 75550',
      },
      {
        coordinates: { x: -97.108065, y: 32.735687 },
        matchedAddress: '100 MAIN ST, ARLINGTON, TX, 76010',
      },
      {
        coordinates: { x: -97.743061, y: 30.267153 },
        matchedAddress: '100 MAIN ST, AUSTIN, TX, 78701',
      },
      {
        coordinates: { x: -95.369803, y: 29.760427 },
        matchedAddress: '100 MAIN ST, HOUSTON, TX, 77002',
      },
    ],
  },
};

const CENSUS_UNMATCHED = {
  result: {
    addressMatches: [],
  },
};

const NFHL_FORT_MYERS_VE = {
  results: [
    {
      layerId: 3,
      layerName: 'FIRM Panels',
      attributes: {
        DFIRM_ID: '12071C',
        FIRM_PAN: '12071C0554G',
        PANEL_TYP: 'Countywide, Panel Printed',
        PRE_DATE: '9/9/9999',
        EFF_DATE: '11/17/2022',
        PNP_REASON: '',
      },
    },
    {
      layerId: 22,
      layerName: 'Political Jurisdictions',
      attributes: {
        DFIRM_ID: '12071C',
        POL_NAME1: 'TOWN OF FORT MYERS BEACH',
        POL_NAME2: '',
        POL_NAME3: '',
        CID: '120673',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      layerName: 'Flood Hazard Zones',
      attributes: {
        DFIRM_ID: '12071C',
        FLD_ZONE: 'VE',
        ZONE_SUBTY: 'COASTAL FLOODPLAIN',
        SFHA_TF: 'T',
        STATIC_BFE: '13',
        V_DATUM: 'NAVD88',
        DEPTH: '-9999',
        LEN_UNIT: 'Feet',
        VELOCITY: '-9999',
        VEL_UNIT: '',
      },
    },
  ],
};

const NFHL_HOUSTON_AE = {
  results: [
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '48201C',
        FIRM_PAN: '48201C0865M',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '5/2/2019',
        PNP_REASON: '',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '48201C',
        POL_NAME1: 'CITY OF HOUSTON',
        POL_NAME2: '',
        CID: '480296',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '48201C',
        FLD_ZONE: 'AE',
        ZONE_SUBTY: 'Null',
        SFHA_TF: 'T',
        STATIC_BFE: '-9999',
        V_DATUM: 'Null',
        DEPTH: '-9999',
        LEN_UNIT: 'Null',
        VELOCITY: '-9999',
        VEL_UNIT: '',
      },
    },
  ],
};

const NFHL_DENVER_OVERLAPPING_PANELS = {
  results: [
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '08005C',
        FIRM_PAN: '08005C0175K',
        PANEL_TYP: 'Countywide, Not Printed',
        EFF_DATE: '12/17/2010',
        PNP_REASON: 'Area Not Included',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '08001C',
        FIRM_PAN: '08001C0900H',
        PANEL_TYP: 'Countywide, Not Printed',
        EFF_DATE: '3/5/2007',
        PNP_REASON: 'Area Not Included',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '080046',
        FIRM_PAN: '0800460201H',
        PANEL_TYP: 'Community Based, Panel Printed',
        EFF_DATE: '9/4/2020',
        PNP_REASON: '',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '080046',
        POL_NAME1: 'CITY AND COUNTY OF DENVER',
        POL_NAME2: '',
        CID: '080046',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '080046',
        FLD_ZONE: 'X',
        ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD',
        SFHA_TF: 'F',
        STATIC_BFE: '-9999',
        V_DATUM: '',
        DEPTH: '-9999',
        LEN_UNIT: '',
        VELOCITY: '-9999',
        VEL_UNIT: '',
      },
    },
  ],
};

const NFHL_HARRIS_FORTBEND_BORDER = {
  results: [
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '48157C',
        FIRM_PAN: '48157C0175L',
        PANEL_TYP: 'Countywide, Not Printed',
        EFF_DATE: '4/2/2014',
        PNP_REASON: 'AREA OUTSIDE COUNTY BOUNDARY',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '48201C',
        FIRM_PAN: '48201C0830L',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '6/18/2007',
        PNP_REASON: '',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '48201C',
        POL_NAME1: 'HARRIS COUNTY',
        POL_NAME2: 'UNINCORPORATED AREAS',
        POL_NAME3: '',
        CID: '480287',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '48201C',
        FLD_ZONE: 'X',
        ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD',
        SFHA_TF: 'F',
        STATIC_BFE: '-9999',
        V_DATUM: 'Null',
        DEPTH: '-9999',
        LEN_UNIT: 'Null',
        VELOCITY: '-9999',
        VEL_UNIT: '',
      },
    },
  ],
};

const NFHL_ASHLEY_TWO_PRINTED_PANELS = {
  results: [
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '22067C',
        FIRM_PAN: '22067C0125C',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '7/6/2016',
        PNP_REASON: 'Null',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '05003C',
        FIRM_PAN: '05003C0600C',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '4/18/2011',
        PNP_REASON: 'Null',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '05003C',
        POL_NAME1: 'ASHLEY COUNTY',
        POL_NAME2: 'Null',
        CID: '050003',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '05003C',
        FLD_ZONE: 'A',
        ZONE_SUBTY: 'Null',
        SFHA_TF: 'T',
        STATIC_BFE: '-9999',
        V_DATUM: 'Null',
        DEPTH: '-9999',
        LEN_UNIT: 'Null',
        VELOCITY: '-9999',
        VEL_UNIT: 'Null',
      },
    },
  ],
};

const NFHL_LOMR_EFFECTIVE = {
  results: [
    {
      layerId: 1,
      attributes: {
        DFIRM_ID: '01003C',
        CASE_NO: '19-04-6434P',
        EFF_DATE: '9/28/2020',
        STATUS: 'Effective',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '01003C',
        FIRM_PAN: '01003C0657M',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '4/19/2019',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '01003C',
        POL_NAME1: 'TOWN OF LOXLEY',
        POL_NAME2: '',
        CID: '010009',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '01003C',
        FLD_ZONE: 'X',
        ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD',
        SFHA_TF: 'F',
        STATIC_BFE: '-9999',
        DEPTH: '-9999',
        VELOCITY: '-9999',
      },
    },
  ],
};

const NFHL_LOMR_INCORPORATED_FLOODWAY = {
  results: [
    {
      layerId: 1,
      attributes: {
        DFIRM_ID: '01015C',
        CASE_NO: '09-04-1158P',
        EFF_DATE: '8/11/2009',
        STATUS: 'Incorporated',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '01015C',
        FIRM_PAN: '01015C0318E',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '3/16/2016',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '01015C',
        POL_NAME1: 'CITY OF ANNISTON',
        CID: '010020',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '01015C',
        FLD_ZONE: 'AE',
        ZONE_SUBTY: 'FLOODWAY',
        SFHA_TF: 'T',
        STATIC_BFE: '-9999',
        DEPTH: '-9999',
        VELOCITY: '-9999',
      },
    },
  ],
};

const NFHL_ZONE_D_UNPRINTED_PANEL = {
  results: [
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '22013C',
        FIRM_PAN: '22013C0325C',
        PANEL_TYP: 'Countywide, Not Printed',
        EFF_DATE: '7/3/2006',
        PNP_REASON: 'NO SPECIAL FLOOD HAZARD AREAS',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '22013C',
        POL_NAME1: 'Bienville Parish',
        POL_NAME2: 'Null',
        CID: '220360',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '22013C',
        FLD_ZONE: 'D',
        ZONE_SUBTY: 'Null',
        SFHA_TF: 'F',
        STATIC_BFE: '-9999',
        V_DATUM: 'Null',
        DEPTH: '-9999',
        LEN_UNIT: 'Null',
        VELOCITY: '-9999',
        VEL_UNIT: 'Null',
      },
    },
  ],
};

const NFHL_OPEN_WATER_PONTCHARTRAIN = {
  results: [
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '22051C',
        FIRM_PAN: '22051C0075F',
        PANEL_TYP: 'Countywide, Not Printed',
        EFF_DATE: '2/2/2018',
        PNP_REASON: 'ALL OPEN WATER',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '22071C',
        FIRM_PAN: '22071C0025F',
        PANEL_TYP: 'Countywide, Not Printed',
        EFF_DATE: '9/30/2016',
        PNP_REASON: 'PANEL NOT PRINTED - OPEN WATER AREA',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '220202',
        POL_NAME1: 'SAINT TAMMANY PARISH',
        POL_NAME2: 'UNINCORPORATED AREAS',
        CID: '225205',
        ANI_TF: 'T',
      },
    },
  ],
};

const NFHL_PR_SAN_JUAN = {
  results: [
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '72000C',
        FIRM_PAN: '72000C0355J',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '11/18/2009',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '72000C',
        POL_NAME1: 'Puerto Rico Unincorporated Areas',
        POL_NAME2: 'Municipio de San Juan',
        POL_NAME3: '',
        CID: '720000',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
      attributes: {
        DFIRM_ID: '72000C',
        FLD_ZONE: 'X',
        ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD',
        SFHA_TF: 'F',
        STATIC_BFE: '-9999',
        DEPTH: '-9999',
        VELOCITY: '-9999',
      },
    },
  ],
};

let fetchMock: Mock;
let svc: NfhlService;

function toolCtx(signal?: AbortSignal) {
  return createMockContext({
    errors: femaGetFloodZone.errors,
    ...(signal ? { signal } : {}),
  });
}

beforeEach(() => {
  fetchMock = vi.fn().mockRejectedValue(new Error('unmocked fetch'));
  vi.stubGlobal('fetch', fetchMock);
  svc = new NfhlService({} as AppConfig);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetNfhlService();
});

describe('singleton lifecycle', () => {
  it('throws before initialization and returns the initialized instance afterward', () => {
    resetNfhlService();
    expect(() => getNfhlService()).toThrow(/initNfhlService/);
    initNfhlService({} as AppConfig);
    expect(getNfhlService()).toBeInstanceOf(NfhlService);
    resetNfhlService();
    expect(() => getNfhlService()).toThrow(/initNfhlService/);
  });
});

describe('NFHL query construction and request counts', () => {
  it('makes exactly 1 NFHL identify call for coordinates with layers=all:1,3,22,28 and clamped mapExtent', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_HOUSTON_AE));

    const result = await svc.lookupFloodZone(
      { latitude: 29.678899602023, longitude: -95.471886832798 },
      toolCtx(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(calledUrls(fetchMock)[0] ?? '');
    expect(url.origin).toBe(NFHL_ORIGIN);
    expect(url.pathname).toBe(NFHL_PATH);
    expect(url.searchParams.get('geometry')).toBe('-95.471886832798,29.678899602023');
    expect(url.searchParams.get('geometryType')).toBe('esriGeometryPoint');
    expect(url.searchParams.get('sr')).toBe('4326');
    expect(url.searchParams.get('layers')).toBe('all:1,3,22,28');
    expect(url.searchParams.get('tolerance')).toBe('0');
    expect(url.searchParams.get('imageDisplay')).toBe('400,400,96');
    expect(url.searchParams.get('returnGeometry')).toBe('false');
    expect(url.searchParams.get('f')).toBe('json');

    const extent = (url.searchParams.get('mapExtent') ?? '').split(',').map(Number);
    expect(extent).toHaveLength(4);
    expect(extent[0]).toBeCloseTo(-95.472886832798, 9);
    expect(extent[1]).toBeCloseTo(29.677899602023, 9);
    expect(extent[2]).toBeCloseTo(-95.470886832798, 9);
    expect(extent[3]).toBeCloseTo(29.679899602023, 9);

    expect(result).toEqual({
      mapped: true,
      coordinates: { latitude: 29.678899602023, longitude: -95.471886832798 },
      flood_zone: 'AE',
      in_sfha: true,
      firm_panel: '48201C0865M',
      panel_effective_date: '2019-05-02',
      community_id: '480296',
      community_name: 'CITY OF HOUSTON',
    });
  });

  it.each([
    [90, 180, '179.999,89.999,180,90'],
    [-90, -180, '-180,-90,-179.999,-89.999'],
  ] as const)('clamps mapExtent at world boundary (%s, %s)', async (lat, lon, expectedExtent) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ results: [] }));

    const result = await svc.lookupFloodZone({ latitude: lat, longitude: lon }, toolCtx());
    expect(result).toEqual({ mapped: false, coordinates: { latitude: lat, longitude: lon } });
    const url = new URL(calledUrls(fetchMock)[0] ?? '');
    expect(url.searchParams.get('mapExtent')).toBe(expectedExtent);
  });

  it('makes exactly 2 HTTP calls for an address lookup (Census Geocoder then NFHL identify)', async () => {
    fetchMock.mockImplementation(async (input) => {
      const raw = input instanceof Request ? input.url : String(input);
      if (isCensusUrl(raw)) return jsonResponse(CENSUS_FORT_MYERS);
      if (isNfhlUrl(raw)) return jsonResponse(NFHL_FORT_MYERS_VE);
      throw new Error(`Unexpected URL: ${raw}`);
    });

    const result = await svc.lookupFloodZone(
      { address: '  1000 Estero Blvd, Fort Myers Beach, FL 33931  ' },
      toolCtx(),
    );

    const urls = calledUrls(fetchMock);
    expect(urls).toHaveLength(2);
    const censusUrl = new URL(urls[0] ?? '');
    expect(censusUrl.origin).toBe(CENSUS_ORIGIN);
    expect(censusUrl.pathname).toBe(CENSUS_PATH);
    expect(censusUrl.searchParams.get('address')).toBe(
      '1000 Estero Blvd, Fort Myers Beach, FL 33931',
    );
    expect(censusUrl.searchParams.get('benchmark')).toBe('Public_AR_Current');
    expect(censusUrl.searchParams.get('format')).toBe('json');

    expect(result).toEqual({
      mapped: true,
      coordinates: { latitude: 26.452677428794, longitude: -81.954871079739 },
      matched_address: '1000 ESTERO BLVD, FORT MYERS BEACH, FL, 33931',
      flood_zone: 'VE',
      zone_subtype: 'COASTAL FLOODPLAIN',
      in_sfha: true,
      static_bfe: 13,
      vertical_datum: 'NAVD88',
      length_unit: 'Feet',
      firm_panel: '12071C0554G',
      panel_effective_date: '2022-11-17',
      community_id: '120673',
      community_name: 'TOWN OF FORT MYERS BEACH',
    });
  });

  it('rejects >100-char or blank address before fetching', async () => {
    const overLimit = 'a'.repeat(101);
    const errTooLong = await expectMcpRejection(
      svc.lookupFloodZone({ address: overLimit }, toolCtx()),
    );
    expect(errTooLong.code).toBe(JsonRpcErrorCode.ValidationError);

    const errBlank = await expectMcpRejection(svc.lookupFloodZone({ address: '   ' }, toolCtx()));
    expect(errBlank.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(errBlank.data?.reason).toBe('missing_location');

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('zone classes, sentinels, negative BFE, and orphaned unit stripping', () => {
  it('parses Zone AO depth and velocity with VEL_UNIT (not V_UNIT)', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '05107C',
              FLD_ZONE: 'AO',
              ZONE_SUBTY: null,
              SFHA_TF: 'T',
              DEPTH: 3,
              LEN_UNIT: 'Feet',
              VELOCITY: 4.5,
              VEL_UNIT: 'Feet/Second',
              V_UNIT: 'WRONG_FIELD',
              STATIC_BFE: -9999,
              V_DATUM: 'NAVD88',
            },
          },
        ],
      }),
    );

    const result = await svc.identifyPoint(34.535, -90.755, toolCtx());
    expect(result).toEqual({
      mapped: true,
      coordinates: { latitude: 34.535, longitude: -90.755 },
      flood_zone: 'AO',
      in_sfha: true,
      depth: 3,
      length_unit: 'Feet',
      velocity: 4.5,
      velocity_unit: 'Feet/Second',
    });
    expect(result).not.toHaveProperty('static_bfe');
    expect(result).not.toHaveProperty('vertical_datum');
  });

  it('parses Zone AH static_bfe while dropping -9999 depth', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '05003C',
              FLD_ZONE: 'AH',
              ZONE_SUBTY: null,
              SFHA_TF: 'T',
              DEPTH: -9999,
              LEN_UNIT: 'Feet',
              STATIC_BFE: 112,
              V_DATUM: 'NAVD88',
              VELOCITY: -9999,
              VEL_UNIT: 'Feet/Second',
            },
          },
        ],
      }),
    );

    const result = await svc.identifyPoint(33.068, -91.57, toolCtx());
    expect(result).toEqual({
      mapped: true,
      coordinates: { latitude: 33.068, longitude: -91.57 },
      flood_zone: 'AH',
      in_sfha: true,
      static_bfe: 112,
      vertical_datum: 'NAVD88',
      length_unit: 'Feet',
    });
    expect(result).not.toHaveProperty('depth');
    expect(result).not.toHaveProperty('velocity');
    expect(result).not.toHaveProperty('velocity_unit');
  });

  it('preserves negative BFEs and zero while dropping -9999 / -9999.0 / Null / NP / blank and orphaned units', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '22071C',
              FLD_ZONE: 'AE',
              ZONE_SUBTY: 'NP',
              SFHA_TF: 'T',
              STATIC_BFE: '-5.5',
              V_DATUM: 'NAVD88',
              DEPTH: '-9999.0',
              LEN_UNIT: 'Feet',
              VELOCITY: '-9999',
              VEL_UNIT: 'Feet/Second',
            },
          },
        ],
      }),
    );

    const belowSeaLevel = await svc.identifyPoint(29.99, -90.08, toolCtx());
    expect(belowSeaLevel.static_bfe).toBe(-5.5);
    expect(belowSeaLevel.vertical_datum).toBe('NAVD88');
    expect(belowSeaLevel.length_unit).toBe('Feet');
    expect(belowSeaLevel).not.toHaveProperty('zone_subtype');
    expect(belowSeaLevel).not.toHaveProperty('depth');
    expect(belowSeaLevel).not.toHaveProperty('velocity');
    expect(belowSeaLevel).not.toHaveProperty('velocity_unit');

    // Orphaned LEN_UNIT, V_DATUM, VEL_UNIT when all parent numbers are sentinel
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '22071C',
              FLD_ZONE: 'X',
              ZONE_SUBTY: '  null  ',
              SFHA_TF: 'U',
              STATIC_BFE: '-9999',
              V_DATUM: 'NAVD88',
              DEPTH: -9999,
              LEN_UNIT: 'Feet',
              VELOCITY: '-9999.00',
              VEL_UNIT: 'Feet/Second',
            },
          },
        ],
      }),
    );

    const orphaned = await svc.identifyPoint(29.95, -90.07, toolCtx());
    expect(orphaned).toEqual({
      mapped: true,
      coordinates: { latitude: 29.95, longitude: -90.07 },
      flood_zone: 'X',
    });

    // Zero BFE is a valid sea-level elevation and retains datum and length_unit
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 28,
            attributes: {
              FLD_ZONE: 'AE',
              SFHA_TF: 'T',
              STATIC_BFE: '0',
              V_DATUM: 'NAVD88',
              LEN_UNIT: 'Feet',
            },
          },
        ],
      }),
    );
    const seaLevel = await svc.identifyPoint(29.96, -90.07, toolCtx());
    expect(seaLevel.static_bfe).toBe(0);
    expect(seaLevel.vertical_datum).toBe('NAVD88');
    expect(seaLevel.length_unit).toBe('Feet');
  });

  it('handles Zone D with an unprinted FIRM panel fallback', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_ZONE_D_UNPRINTED_PANEL));
    const result = await svc.identifyPoint(32.366009, -93.100802, toolCtx());
    expect(result).toEqual({
      mapped: true,
      coordinates: { latitude: 32.366009, longitude: -93.100802 },
      flood_zone: 'D',
      in_sfha: false,
      firm_panel: '22013C0325C',
      panel_effective_date: '2006-07-03',
      community_id: '220360',
      community_name: 'Bienville Parish',
    });
  });

  it('handles sparse Layer 28 payloads without inventing missing fields', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 28,
            attributes: {
              FLD_ZONE: 'A',
            },
          },
        ],
      }),
    );

    const result = await svc.identifyPoint(35.0, -97.0, toolCtx());
    expect(result).toEqual({
      mapped: true,
      coordinates: { latitude: 35.0, longitude: -97.0 },
      flood_zone: 'A',
    });
  });

  it('falls back to printed Layer 3 panel and Layer 22 community when Layer 28 omits DFIRM_ID', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 3,
            attributes: {
              FIRM_PAN: '12071C0001A',
              PANEL_TYP: 'Countywide, Not Printed',
              EFF_DATE: '1/1/2020',
            },
          },
          {
            layerId: 3,
            attributes: {
              FIRM_PAN: '12071C0554G',
              PANEL_TYP: 'Countywide, Panel Printed',
              EFF_DATE: '2/29/2020',
            },
          },
          {
            layerId: 22,
            attributes: {
              POL_NAME1: 'TOWN OF FORT MYERS BEACH',
              CID: '120673',
              ANI_TF: 'F',
            },
          },
          {
            layerId: 28,
            attributes: {
              FLD_ZONE: 'VE',
              SFHA_TF: 'T',
            },
          },
        ],
      }),
    );

    const result = await svc.identifyPoint(26.45, -81.95, toolCtx());
    expect(result.firm_panel).toBe('12071C0554G');
    expect(result.panel_effective_date).toBe('2020-02-29');
    expect(result.community_id).toBe('120673');
    expect(result.community_name).toBe('TOWN OF FORT MYERS BEACH');
  });

  it('prefers the Layer 28 polygon backed by a printed Layer 3 panel and skips AREA NOT INCLUDED rows', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 3,
            attributes: {
              DFIRM_ID: '08005C',
              FIRM_PAN: '08005C0175K',
              PANEL_TYP: 'Countywide, Not Printed',
              EFF_DATE: '12/17/2010',
            },
          },
          {
            layerId: 3,
            attributes: {
              DFIRM_ID: '080046',
              FIRM_PAN: '0800460201H',
              PANEL_TYP: 'Community Based, Panel Printed',
              EFF_DATE: '9/4/2020',
            },
          },
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '08005C',
              FLD_ZONE: 'AREA NOT INCLUDED',
              SFHA_TF: 'F',
            },
          },
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '08005C',
              FLD_ZONE: 'D',
              SFHA_TF: 'F',
            },
          },
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '080046',
              FLD_ZONE: 'AE',
              SFHA_TF: 'T',
            },
          },
        ],
      }),
    );

    const result = await svc.identifyPoint(39.7392, -104.9903, toolCtx());
    expect(result.mapped).toBe(true);
    expect(result.flood_zone).toBe('AE');
    expect(result.firm_panel).toBe('0800460201H');
  });
});

describe('DFIRM_ID joins, overlapping panels, LOMRs, communities, and unmapped points', () => {
  it('joins Denver overlapping panels on DFIRM_ID and picks the 3rd printed panel', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_DENVER_OVERLAPPING_PANELS));
    const result = await svc.identifyPoint(39.7392, -104.9903, toolCtx());
    expect(result).toEqual({
      mapped: true,
      coordinates: { latitude: 39.7392, longitude: -104.9903 },
      flood_zone: 'X',
      zone_subtype: 'AREA OF MINIMAL FLOOD HAZARD',
      in_sfha: false,
      firm_panel: '0800460201H',
      panel_effective_date: '2020-09-04',
      community_id: '080046',
      community_name: 'CITY AND COUNTY OF DENVER',
    });
  });

  it('joins Harris/Fort Bend border panel and composes POL_NAME1 + POL_NAME2', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_HARRIS_FORTBEND_BORDER));
    const result = await svc.identifyPoint(29.69, -95.625, toolCtx());
    expect(result.firm_panel).toBe('48201C0830L');
    expect(result.panel_effective_date).toBe('2007-06-18');
    expect(result.community_id).toBe('480287');
    expect(result.community_name).toBe('HARRIS COUNTY, UNINCORPORATED AREAS');
  });

  it('composes Puerto Rico POL_NAME1 + POL_NAME2 and preserves territory CID', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_PR_SAN_JUAN));
    const result = await svc.identifyPoint(18.464453, -66.117751, toolCtx());
    expect(result.community_id).toBe('720000');
    expect(result.community_name).toBe('Puerto Rico Unincorporated Areas, Municipio de San Juan');
  });

  it('matches the second printed panel when two counties overlap on DFIRM_ID', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_ASHLEY_TWO_PRINTED_PANELS));
    const result = await svc.identifyPoint(33.063067, -91.577923, toolCtx());
    expect(result.firm_panel).toBe('05003C0600C');
    expect(result.panel_effective_date).toBe('2011-04-18');
    expect(result.community_id).toBe('050003');
  });

  it('prefers printed panels within the same DFIRM_ID and skips panels from mismatched studies', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 3,
            attributes: {
              DFIRM_ID: '12011C',
              FIRM_PAN: '12011C0001A',
              PANEL_TYP: 'Countywide, Not Printed',
              EFF_DATE: '1/1/2024',
              PNP_REASON: 'AREA NOT INCLUDED',
            },
          },
          {
            layerId: 3,
            attributes: {
              DFIRM_ID: '12011C',
              FIRM_PAN: '12011C0727J',
              PANEL_TYP: 'Countywide, Panel Printed',
              EFF_DATE: 1722384000000, // 2024-07-31T00:00:00Z epoch ms
            },
          },
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '12011C',
              FLD_ZONE: 'X',
              SFHA_TF: 'F',
            },
          },
        ],
      }),
    );

    const printed = await svc.identifyPoint(25.975, -80.1918, toolCtx());
    expect(printed.firm_panel).toBe('12011C0727J');
    expect(printed.panel_effective_date).toBe('2024-07-31');

    // Mismatched DFIRM_ID only: omit panel rather than attaching the wrong county's panel
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 3,
            attributes: {
              DFIRM_ID: '99999C',
              FIRM_PAN: '99999C0001A',
              PANEL_TYP: 'Countywide, Panel Printed',
              EFF_DATE: '9/9/9999',
            },
          },
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '12011C',
              FLD_ZONE: 'AE',
              SFHA_TF: 'T',
            },
          },
        ],
      }),
    );

    const noCrossJoin = await svc.identifyPoint(25.975, -80.1918, toolCtx());
    expect(noCrossJoin).not.toHaveProperty('firm_panel');
    expect(noCrossJoin).not.toHaveProperty('panel_effective_date');
  });

  it('keeps Effective and Revalidated LOMRs, deduplicates CASE_NO, and excludes obsolete statuses', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_LOMR_EFFECTIVE));
    const single = await svc.identifyPoint(30.61505, -87.755948, toolCtx());
    expect(single.map_revisions).toEqual([
      { case_number: '19-04-6434P', effective_date: '2020-09-28', status: 'Effective' },
    ]);

    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_LOMR_INCORPORATED_FLOODWAY));
    const incorporated = await svc.identifyPoint(33.627926, -85.785427, toolCtx());
    expect(incorporated.flood_zone).toBe('AE');
    expect(incorporated.zone_subtype).toBe('FLOODWAY');
    expect(incorporated).not.toHaveProperty('map_revisions');

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 1,
            attributes: {
              DFIRM_ID: '01003C',
              CASE_NO: '19-04-6434P',
              EFF_DATE: '9/9/9999',
              STATUS: 'Effective',
            },
          },
          {
            layerId: 1,
            attributes: {
              DFIRM_ID: '01003C',
              CASE_NO: '19-04-6434P',
              EFF_DATE: '9/28/2020',
              STATUS: 'EFFECTIVE',
            },
          },
          {
            layerId: 1,
            attributes: {
              DFIRM_ID: '01003C',
              CASE_NO: '21-04-0001P',
              EFF_DATE: '1/15/2022',
              STATUS: 'Revalidated',
            },
          },
          {
            layerId: 1,
            attributes: {
              DFIRM_ID: '01003C',
              CASE_NO: '10-04-0002P',
              EFF_DATE: '5/1/2010',
              STATUS: 'Superseded',
            },
          },
          {
            layerId: 1,
            attributes: {
              DFIRM_ID: '01003C',
              CASE_NO: '11-04-0003P',
              EFF_DATE: '5/1/2011',
              STATUS: 'Superceded',
            },
          },
          {
            layerId: 1,
            attributes: {
              DFIRM_ID: '01003C',
              CASE_NO: '12-04-0004P',
              EFF_DATE: '5/1/2012',
              STATUS: 'NP',
            },
          },
          {
            layerId: 1,
            attributes: {
              DFIRM_ID: '99999C',
              CASE_NO: '22-04-9999P',
              EFF_DATE: '6/1/2022',
              STATUS: 'Effective',
            },
          },
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '01003C',
              FLD_ZONE: 'AE',
              SFHA_TF: 'T',
            },
          },
        ],
      }),
    );

    const mixed = await svc.identifyPoint(30.615, -87.756, toolCtx());
    expect(mixed.map_revisions).toEqual([
      { case_number: '19-04-6434P', effective_date: '2020-09-28', status: 'Effective' },
      { case_number: '21-04-0001P', effective_date: '2022-01-15', status: 'Revalidated' },
    ]);
  });

  it('excludes Layer 22 rows with ANI_TF === T even when mapped', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 22,
            attributes: {
              DFIRM_ID: '22071C',
              POL_NAME1: 'EXCLUDED PARISH',
              CID: '220001',
              ANI_TF: 'T',
            },
          },
          {
            layerId: 22,
            attributes: {
              DFIRM_ID: '22071C',
              POL_NAME1: 'INCLUDED CITY',
              CID: '220002',
              ANI_TF: 'F',
            },
          },
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '22071C',
              FLD_ZONE: 'AE',
              SFHA_TF: 'T',
            },
          },
        ],
      }),
    );

    const result = await svc.identifyPoint(29.95, -90.07, toolCtx());
    expect(result.community_id).toBe('220002');
    expect(result.community_name).toBe('INCLUDED CITY');
  });

  it('returns mapped: false with all zone/panel/community fields omitted when Layer 28 is absent (Lake Pontchartrain)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_OPEN_WATER_PONTCHARTRAIN));

    const result = await svc.identifyPoint(30.2, -90.1, toolCtx());
    expect(result).toEqual({
      mapped: false,
      coordinates: { latitude: 30.2, longitude: -90.1 },
    });
  });

  it('returns mapped: false when Layer 28 only contains AREA NOT INCLUDED or empty results', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        results: [
          {
            layerId: 28,
            attributes: {
              DFIRM_ID: '08005C',
              FLD_ZONE: 'AREA NOT INCLUDED',
              SFHA_TF: 'F',
            },
          },
        ],
      }),
    );
    expect(await svc.identifyPoint(39.73, -104.99, toolCtx())).toEqual({
      mapped: false,
      coordinates: { latitude: 39.73, longitude: -104.99 },
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ results: [] }));
    expect(await svc.identifyPoint(42.8727, -100.551, toolCtx())).toEqual({
      mapped: false,
      coordinates: { latitude: 42.8727, longitude: -100.551 },
    });
  });
});

describe('Census Geocoder error handling and deduplication', () => {
  it('throws address_not_found (NotFound) on zero matches without calling NFHL', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CENSUS_UNMATCHED));

    const err = await expectMcpRejection(
      svc.lookupFloodZone({ address: 'PO Box 1234, Houston, TX 77001' }, toolCtx()),
    );
    expect(err.code).toBe(JsonRpcErrorCode.NotFound);
    expect(err.data?.reason).toBe('address_not_found');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws ambiguous_address listing both matches and never silently picks match 0', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CENSUS_AMBIGUOUS_PENNSYLVANIA));

    const err = await expectMcpRejection(
      svc.lookupFloodZone({ address: '1600 Pennsylvania Ave, Washington, DC' }, toolCtx()),
    );
    expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(err.data?.reason).toBe('ambiguous_address');
    expect(err.data?.candidates).toEqual([
      '1600 PENNSYLVANIA AVE SE, WASHINGTON, DC, 20003',
      '1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500',
    ]);
    expect(err.message).toContain('1600 PENNSYLVANIA AVE SE, WASHINGTON, DC, 20003');
    expect(err.message).toContain('1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('caps ambiguous_address candidates at 5 and reports total match count', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CENSUS_AMBIGUOUS_MANY));

    const err = await expectMcpRejection(
      svc.lookupFloodZone({ address: '100 Main St, TX' }, toolCtx()),
    );
    expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(err.data?.reason).toBe('ambiguous_address');
    expect(err.data?.candidates).toHaveLength(5);
    expect(err.data?.matchCount).toBe(7);
    expect(err.message).toContain('showing 5 of 7');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deduplicates exact identical Census matches and proceeds to NFHL', async () => {
    const duplicated = {
      result: {
        addressMatches: [
          CENSUS_FORT_MYERS.result.addressMatches[0],
          { ...CENSUS_FORT_MYERS.result.addressMatches[0] },
        ],
      },
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(duplicated))
      .mockResolvedValueOnce(jsonResponse(NFHL_FORT_MYERS_VE));

    const result = await svc.lookupFloodZone(
      { address: '1000 Estero Blvd, Fort Myers Beach, FL 33931' },
      toolCtx(),
    );
    expect(result.flood_zone).toBe('VE');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects out-of-bounds or non-numeric coordinates from Census without retrying', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        result: {
          addressMatches: [
            {
              coordinates: { x: 999, y: 26.45 },
              matchedAddress: 'BAD COORD ST',
            },
          ],
        },
      }),
    );

    const err = await expectMcpRejection(svc.geocodeAddress('100 Bad St', toolCtx()));
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.data?.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects non-object addressMatches entries as serviceUnavailable rather than address_not_found', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { addressMatches: [null] } }));

    const err = await expectMcpRejection(svc.geocodeAddress('100 Bad St', toolCtx()));
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.data?.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('appends coordinates to ambiguous_address candidates that share the same matchedAddress', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        result: {
          addressMatches: [
            {
              coordinates: { x: -95.4, y: 29.7 },
              matchedAddress: '100 MAIN ST, ANYTOWN, TX, 77001',
            },
            {
              coordinates: { x: -95.5, y: 29.8 },
              matchedAddress: '100 MAIN ST, ANYTOWN, TX, 77001',
            },
          ],
        },
      }),
    );

    const err = await expectMcpRejection(
      svc.lookupFloodZone({ address: '100 Main St, Anytown, TX' }, toolCtx()),
    );
    expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(err.data?.reason).toBe('ambiguous_address');
    expect(err.data?.candidates).toEqual([
      '100 MAIN ST, ANYTOWN, TX, 77001 (29.7, -95.4)',
      '100 MAIN ST, ANYTOWN, TX, 77001 (29.8, -95.5)',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('ArcGIS HTTP 200 errors, malformed payloads, retries, shared deadline, and cancellation', () => {
  it('fails fast on deterministic ArcGIS HTTP 200 { error: { code: 400 } } instead of returning mapped: false', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        error: {
          code: 400,
          message: "Missing 'geometry' for identify operation.",
          details: [],
        },
      }),
    );

    const err = await expectMcpRejection(svc.identifyPoint(26.45, -81.95, toolCtx()));
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.data?.arcgisCode).toBe(400);
    expect(err.data?.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails fast on malformed JSON without a results array instead of returning mapped: false', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'ok' }));

    const err = await expectMcpRejection(svc.identifyPoint(26.45, -81.95, toolCtx()));
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.data?.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['null element', { results: [null] }],
    ['missing layerId/attributes', { results: [{ unexpected: true }] }],
    ['non-object attributes', { results: [{ layerId: 28, attributes: 'bad' }] }],
  ])(
    'fails fast on malformed results entry (%s) instead of returning mapped: false',
    async (_label, payload) => {
      fetchMock.mockResolvedValueOnce(jsonResponse(payload));

      const err = await expectMcpRejection(svc.identifyPoint(26.45, -81.95, toolCtx()));
      expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(err.data?.retryable).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('retries ECONNRESET, HTTP 503, HTML 200, and ArcGIS 500 error envelopes and succeeds', async () => {
    vi.useFakeTimers();
    const resetErr = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    fetchMock
      .mockRejectedValueOnce(resetErr)
      .mockResolvedValueOnce(htmlResponse(503))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 500, message: 'MapServer busy' } }))
      .mockResolvedValueOnce(jsonResponse(NFHL_FORT_MYERS_VE));

    const pending = svc.identifyPoint(26.452677, -81.954871, toolCtx());
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.mapped).toBe(true);
    expect(result.flood_zone).toBe('VE');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('retries HTML 200 maintenance page on Census Geocoder and recovers', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(htmlResponse(200))
      .mockResolvedValueOnce(jsonResponse(CENSUS_FORT_MYERS))
      .mockResolvedValueOnce(jsonResponse(NFHL_FORT_MYERS_VE));

    const pending = svc.lookupFloodZone(
      { address: '1000 Estero Blvd, Fort Myers Beach, FL 33931' },
      toolCtx(),
    );
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.flood_zone).toBe('VE');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('shares one FEMA_REQUEST_TIMEOUT_MS deadline across Geocoder and NFHL identify', async () => {
    vi.useFakeTimers();
    vi.spyOn(serverConfig, 'getServerConfig').mockReturnValue({
      ...serverConfig.getServerConfig(),
      requestTimeoutMs: 10_000,
    });
    const budgeted = new NfhlService({} as AppConfig);

    // Geocoder takes 4,000 ms; NFHL stalls forever and must time out at 10,000 ms total (6,000 ms into NFHL).
    fetchMock
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(jsonResponse(CENSUS_FORT_MYERS)), 4_000);
            init?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(init.signal?.reason);
              },
              { once: true },
            );
          }),
      )
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      );

    const pending = expectMcpRejection(
      budgeted.lookupFloodZone(
        { address: '1000 Estero Blvd, Fort Myers Beach, FL 33931' },
        toolCtx(),
      ),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(err.code).toBe(JsonRpcErrorCode.Timeout);
    expect(err.data).toMatchObject({
      reason: 'retry_deadline_exceeded',
      deadlineMs: 10_000,
      elapsedMs: 10_000,
      retryable: true,
    });
    expect(err.message).toContain('FEMA NFHL');
    expect(err.message).not.toMatch(/NfhlService|https?:/);
  });

  it('skips NFHL entirely when Geocoder consumes the entire shared timeout budget', async () => {
    vi.useFakeTimers();
    vi.spyOn(serverConfig, 'getServerConfig').mockReturnValue({
      ...serverConfig.getServerConfig(),
      requestTimeoutMs: 5_000,
    });
    const budgeted = new NfhlService({} as AppConfig);

    // Geocoder resolves at exactly 5,000 ms, leaving 0 ms for NFHL.
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(jsonResponse(CENSUS_FORT_MYERS)), 5_000);
        }),
    );

    const pending = expectMcpRejection(
      budgeted.lookupFloodZone(
        { address: '1000 Estero Blvd, Fort Myers Beach, FL 33931' },
        toolCtx(),
      ),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const err = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err.code).toBe(JsonRpcErrorCode.Timeout);
    expect(err.data?.reason).toBe('retry_deadline_exceeded');
    expect(err.data?.retryable).toBe(true);
  });

  it('aborts in-flight fetch with exact caller reason and propagates cancellation without retrying', async () => {
    const controller = new AbortController();
    const cancelReason = new DOMException('Caller cancelled', 'AbortError');
    let capturedSignal: AbortSignal | undefined;

    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );

    const pending = svc.identifyPoint(26.45, -81.95, toolCtx(controller.signal));
    controller.abort(cancelReason);

    let thrown: unknown;
    try {
      await pending;
    } catch (error) {
      thrown = error;
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(true);
    expect(capturedSignal?.reason).toBe(cancelReason);
    expect(thrown).toBe(cancelReason);
  });

  it('stops before calling NFHL when caller cancels during Geocoder', async () => {
    const controller = new AbortController();
    const cancelReason = new DOMException('Caller cancelled', 'AbortError');

    fetchMock.mockImplementationOnce(async () => {
      controller.abort(cancelReason);
      return jsonResponse(CENSUS_FORT_MYERS);
    });

    await expect(
      svc.lookupFloodZone(
        { address: '1000 Estero Blvd, Fort Myers Beach, FL 33931' },
        toolCtx(controller.signal),
      ),
    ).rejects.toBe(cancelReason);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
