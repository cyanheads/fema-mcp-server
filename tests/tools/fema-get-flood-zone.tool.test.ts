/**
 * @fileoverview Tool-boundary contract tests for fema_get_flood_zone — input validation,
 * inputAliases, declared errors + recovery hints, enrichment notices, timeout/cancellation
 * behavior, and lossless Markdown / JSON fallback rendering on both surfaces.
 * @module tests/tools/fema-get-flood-zone.tool.test
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import * as serverConfig from '@/config/server-config.js';
import { femaGetFloodZone } from '@/mcp-server/tools/definitions/fema-get-flood-zone.tool.js';
import { initNfhlService, resetNfhlService } from '@/services/nfhl/nfhl-service.js';
import { jsonFallback, renderedText } from '../helpers/rendered-markdown.js';

const CENSUS_ORIGIN = 'https://geocoding.geo.census.gov';
const CENSUS_PATH = '/geocoder/locations/onelineaddress';
const NFHL_ORIGIN = 'https://hazards.fema.gov';
const NFHL_PATH = '/arcgis/rest/services/public/NFHL/MapServer/identify';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json;charset=UTF-8' },
  });
}

function isCensusUrl(raw: string): boolean {
  const parsed = new URL(raw);
  return parsed.origin === CENSUS_ORIGIN && parsed.pathname === CENSUS_PATH;
}

function isNfhlUrl(raw: string): boolean {
  const parsed = new URL(raw);
  return parsed.origin === NFHL_ORIGIN && parsed.pathname === NFHL_PATH;
}

function textContent(blocks: readonly { type: string; text?: string }[]): string {
  return blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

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

const CENSUS_AMBIGUOUS = {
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

const NFHL_VE = {
  results: [
    {
      layerId: 1,
      attributes: {
        DFIRM_ID: '12071C',
        CASE_NO: '23-04-1234P',
        EFF_DATE: '6/1/2024',
        STATUS: 'Effective',
      },
    },
    {
      layerId: 3,
      attributes: {
        DFIRM_ID: '12071C',
        FIRM_PAN: '12071C0554G',
        PANEL_TYP: 'Countywide, Panel Printed',
        EFF_DATE: '11/17/2022',
      },
    },
    {
      layerId: 22,
      attributes: {
        DFIRM_ID: '12071C',
        POL_NAME1: 'TOWN OF FORT MYERS BEACH',
        CID: '120673',
        ANI_TF: 'F',
      },
    },
    {
      layerId: 28,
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

const NFHL_OPEN_WATER = {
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
      layerId: 22,
      attributes: {
        DFIRM_ID: '220202',
        POL_NAME1: 'SAINT TAMMANY PARISH',
        CID: '225205',
        ANI_TF: 'T',
      },
    },
  ],
};

let fetchMock: Mock;

beforeEach(() => {
  fetchMock = vi.fn().mockRejectedValue(new Error('unmocked fetch'));
  vi.stubGlobal('fetch', fetchMock);
  initNfhlService({} as AppConfig);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetNfhlService();
});

describe('schema metadata and inputAliases', () => {
  it('advertises flat canonical keys only and read-only open-world annotations', () => {
    expect(Object.keys(femaGetFloodZone.input.shape).sort()).toEqual([
      'address',
      'latitude',
      'longitude',
    ]);
    expect(femaGetFloodZone.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
  });

  it.each([
    ['lat + lon', { lat: 26.452677428794, lon: -81.954871079739 }],
    ['lat + lng', { lat: 26.452677428794, lng: -81.954871079739 }],
    ['LAT + LNG (case variant)', { LAT: 26.452677428794, LNG: -81.954871079739 }],
  ] as const)('maps %s identically to canonical latitude/longitude', async (_, aliasedArgs) => {
    fetchMock.mockImplementation(async () => jsonResponse(NFHL_VE));
    const canonical = await runToolContract<AnyToolDefinition>(femaGetFloodZone, {
      latitude: 26.452677428794,
      longitude: -81.954871079739,
    });
    const aliased = await runToolContract<AnyToolDefinition>(femaGetFloodZone, aliasedArgs);

    expect(aliased.isError).toBeUndefined();
    expect(aliased.structuredContent).toEqual(canonical.structuredContent);
    expect(aliased.content).toEqual(canonical.content);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['lat + latitude', { lat: 26.45, latitude: 26.45, longitude: -81.95 }],
    ['lon + longitude', { latitude: 26.45, lon: -81.95, longitude: -81.95 }],
    ['lon + lng', { latitude: 26.45, lon: -81.95, lng: -81.95 }],
  ] as const)('rejects alias conflict (%s) with zero HTTP calls', async (_, args) => {
    const result = await runToolContract<AnyToolDefinition>(femaGetFloodZone, args);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_arguments' },
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('input validation and declared errors on both surfaces', () => {
  it.each([
    ['empty object', {}],
    ['blank address stripped on readOnlyHint tool', { address: '' }],
    ['whitespace-only address', { address: '   ' }],
    ['latitude only', { latitude: 26.45 }],
    ['longitude only', { longitude: -81.95 }],
    ['aliased lat only', { lat: 26.45 }],
    ['aliased lng only', { lng: -81.95 }],
  ] as const)('rejects %s with missing_location and zero HTTP calls', async (_, args) => {
    const result = await runToolContract<AnyToolDefinition>(femaGetFloodZone, args);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'missing_location',
          recovery: { hint: expect.stringContaining('latitude and longitude') },
        },
      },
    });
    const text = textContent(result.content);
    expect(text).toContain('missing_location');
    expect(text).toContain('latitude and longitude');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      'address + latitude + longitude',
      { address: '1000 Estero Blvd, FL', latitude: 26.45, longitude: -81.95 },
    ],
    ['address + latitude', { address: '1000 Estero Blvd, FL', latitude: 26.45 }],
    ['address + longitude', { address: '1000 Estero Blvd, FL', longitude: -81.95 }],
    ['address + aliased lat', { address: '1000 Estero Blvd, FL', lat: 26.45 }],
    ['address + aliased lng', { address: '1000 Estero Blvd, FL', lng: -81.95 }],
  ] as const)('rejects %s with conflicting_location and zero HTTP calls', async (_, args) => {
    const result = await runToolContract<AnyToolDefinition>(femaGetFloodZone, args);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'conflicting_location',
          recovery: { hint: expect.stringContaining('not both') },
        },
      },
    });
    const text = textContent(result.content);
    expect(text).toContain('conflicting_location');
    expect(text).toContain('not both');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects >100-character address and out-of-range coordinates at schema boundary with zero HTTP calls', async () => {
    const over100 = await runToolContract<AnyToolDefinition>(femaGetFloodZone, {
      address: 'a'.repeat(101),
    });
    expect(over100.isError).toBe(true);
    expect(over100.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
    });

    const badLat = await runToolContract<AnyToolDefinition>(femaGetFloodZone, {
      latitude: 91,
      longitude: -81.95,
    });
    expect(badLat.isError).toBe(true);
    expect(badLat.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
    });

    const badLon = await runToolContract<AnyToolDefinition>(femaGetFloodZone, {
      latitude: 26.45,
      longitude: -181,
    });
    expect(badLon.isError).toBe(true);
    expect(badLon.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts an address at the exact 100-character limit', async () => {
    const exact100 = '1000 Estero Blvd, Fort Myers Beach, FL 33931'.padEnd(100, ' ');
    expect(exact100.length).toBe(100);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(CENSUS_FORT_MYERS))
      .mockResolvedValueOnce(jsonResponse(NFHL_VE));

    const result = await runToolContract(femaGetFloodZone, { address: exact100 });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ mapped: true, flood_zone: 'VE' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserves caller cancellation even when aborted with a TimeoutError', async () => {
    const caller = new AbortController();
    const cancelReason = new DOMException('cancelled', 'TimeoutError');
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );

    const pending = runToolContract(
      femaGetFloodZone,
      { latitude: 26.45, longitude: -81.95 },
      { context: { signal: caller.signal } },
    );
    caller.abort(cancelReason);
    const result = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled, message: 'cancelled' },
    });
    expect(textContent(result.content)).not.toContain('retry_deadline_exceeded');
  });

  it('accepts form-client blank address paired with valid coordinates', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_VE));
    const result = await runToolContract<AnyToolDefinition>(femaGetFloodZone, {
      address: '',
      latitude: 26.452677428794,
      longitude: -81.954871079739,
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ mapped: true, flood_zone: 'VE' });
    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces address_not_found and ambiguous_address with contract recovery on both surfaces', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { addressMatches: [] } }));
    const missing = await runToolContract(femaGetFloodZone, {
      address: 'PO Box 1234, Houston, TX 77001',
    });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.NotFound,
        data: {
          reason: 'address_not_found',
          recovery: { hint: expect.stringContaining('latitude and longitude') },
        },
      },
    });
    expect(textContent(missing.content)).toContain('address_not_found');

    fetchMock.mockResolvedValueOnce(jsonResponse(CENSUS_AMBIGUOUS));
    const ambiguous = await runToolContract(femaGetFloodZone, {
      address: '1600 Pennsylvania Ave, Washington, DC',
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'ambiguous_address',
          candidates: [
            '1600 PENNSYLVANIA AVE SE, WASHINGTON, DC, 20003',
            '1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500',
          ],
          recovery: { hint: expect.stringContaining('candidate addresses') },
        },
      },
    });
    const text = textContent(ambiguous.content);
    expect(text).toContain('1600 PENNSYLVANIA AVE SE, WASHINGTON, DC, 20003');
    expect(text).toContain('1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500');
    expect(text).toContain('ambiguous_address');
  });

  it('surfaces retry_deadline_exceeded on both surfaces without leaking URLs or class names', async () => {
    vi.useFakeTimers();
    vi.spyOn(serverConfig, 'getServerConfig').mockReturnValue({
      ...serverConfig.getServerConfig(),
      requestTimeoutMs: 12_345,
    });
    initNfhlService({} as AppConfig);
    fetchMock.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );

    const pending = runToolContract(femaGetFloodZone, { latitude: 26.45, longitude: -81.95 });
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: {
          reason: 'retry_deadline_exceeded',
          deadlineMs: 12_345,
          elapsedMs: 12_345,
          retryAttempts: 1,
          retryable: true,
          recovery: { hint: expect.stringContaining('Retry') },
        },
      },
    });
    for (const surface of [result.structuredContent, result.content]) {
      const serialized = JSON.stringify(surface);
      expect(serialized).toContain('FEMA NFHL');
      expect(serialized).toContain('retry_deadline_exceeded');
      expect(serialized).not.toMatch(/NfhlService|https?:/);
    }
  });

  it('propagates caller cancellation through runToolContract with exact abort reason', async () => {
    const caller = new AbortController();
    const cancelReason = new DOMException('Caller cancelled', 'AbortError');
    let capturedSignal: AbortSignal | undefined;

    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );

    const pending = runToolContract(
      femaGetFloodZone,
      { latitude: 26.45, longitude: -81.95 },
      { context: { signal: caller.signal } },
    );
    caller.abort(cancelReason);
    const result = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.reason).toBe(cancelReason);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.RequestCancelled,
        message: 'Caller cancelled',
      },
    });
    expect(textContent(result.content)).toContain('Caller cancelled');
    expect(textContent(result.content)).not.toContain('retry_deadline_exceeded');
  });
});

describe('notices, structuredContent, and literal Markdown / JSON fallback parity', () => {
  it('omits notice on mapped coordinate calls and mirrors every field via renderedText', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_VE));

    const result = await runToolContract(femaGetFloodZone, {
      latitude: 26.452677428794,
      longitude: -81.954871079739,
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      mapped: true,
      coordinates: { latitude: 26.452677428794, longitude: -81.954871079739 },
      flood_zone: 'VE',
      zone_subtype: 'COASTAL FLOODPLAIN',
      in_sfha: true,
      static_bfe: 13,
      vertical_datum: 'NAVD88',
      length_unit: 'Feet',
      firm_panel: '12071C0554G',
      panel_effective_date: '2022-11-17',
      map_revisions: [
        { case_number: '23-04-1234P', effective_date: '2024-06-01', status: 'Effective' },
      ],
      community_id: '120673',
      community_name: 'TOWN OF FORT MYERS BEACH',
    });

    const parsed = renderedText(textContent(result.content)).join('\n');
    for (const expected of [
      'Flood Zone VE — COASTAL FLOODPLAIN',
      'Mapped: true | In SFHA: true',
      '26.452677428794, -81.954871079739',
      'Static BFE: 13 Feet (NAVD88)',
      '12071C0554G (effective 2022-11-17)',
      'TOWN OF FORT MYERS BEACH (CID 120673)',
      '23-04-1234P — Effective (effective 2024-06-01)',
    ]) {
      expect(parsed).toContain(expected);
    }
  });

  it('adds street-range interpolation notice on mapped address calls on both surfaces', async () => {
    fetchMock.mockImplementation(async (input) => {
      const raw = input instanceof Request ? input.url : String(input);
      if (isCensusUrl(raw)) return jsonResponse(CENSUS_FORT_MYERS);
      if (isNfhlUrl(raw)) return jsonResponse(NFHL_VE);
      throw new Error(`Unexpected URL: ${raw}`);
    });

    const result = await runToolContract(femaGetFloodZone, {
      address: '1000 Estero Blvd, Fort Myers Beach, FL 33931',
    });

    expect(result.structuredContent).toMatchObject({
      mapped: true,
      matched_address: '1000 ESTERO BLVD, FORT MYERS BEACH, FL, 33931',
      flood_zone: 'VE',
      notice: expect.stringContaining('interpolates street addresses'),
    });
    const parsed = renderedText(textContent(result.content)).join('\n');
    expect(parsed).toContain('1000 ESTERO BLVD, FORT MYERS BEACH, FL, 33931');
    expect(parsed).toContain('interpolates street addresses');
  });

  it('adds unmapped digital coverage notice (never "no flood risk") on open-water points', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(NFHL_OPEN_WATER));

    const result = await runToolContract(femaGetFloodZone, {
      latitude: 30.2,
      longitude: -90.1,
    });

    expect(result.structuredContent).toEqual({
      mapped: false,
      coordinates: { latitude: 30.2, longitude: -90.1 },
      notice: expect.stringContaining('not digitally mapped'),
    });
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).toContain('does not mean zero flood risk');
    expect(notice).not.toMatch(/\bno flood risk\b/i);

    const parsed = renderedText(textContent(result.content)).join('\n');
    expect(parsed).toContain('Mapped: false');
    expect(parsed).toContain('not digitally mapped');
    expect(parsed).not.toContain('SAINT TAMMANY');
    expect(parsed).not.toContain('22051C0075F');
  });

  it('composes both unmapped and street-interpolation notices when an address resolves to an unmapped point', async () => {
    fetchMock.mockImplementation(async (input) => {
      const raw = input instanceof Request ? input.url : String(input);
      if (isCensusUrl(raw)) return jsonResponse(CENSUS_FORT_MYERS);
      if (isNfhlUrl(raw)) return jsonResponse({ results: [] });
      throw new Error(`Unexpected URL: ${raw}`);
    });

    const result = await runToolContract(femaGetFloodZone, {
      address: '1000 Estero Blvd, Fort Myers Beach, FL 33931',
    });

    expect(result.structuredContent).toMatchObject({
      mapped: false,
      matched_address: '1000 ESTERO BLVD, FORT MYERS BEACH, FL, 33931',
      notice: expect.stringMatching(/not digitally mapped.*interpolates street addresses/),
    });
    const parsed = renderedText(textContent(result.content)).join('\n');
    expect(parsed).toContain('not digitally mapped');
    expect(parsed).toContain('interpolates street addresses');
  });

  it('preserves literal Markdown-special characters through renderedText', () => {
    const sample = femaGetFloodZone.output.parse({
      mapped: true,
      coordinates: { latitude: 34.535, longitude: -90.755 },
      matched_address: '100 *MAIN* [ST](https://example.com)',
      flood_zone: 'AO',
      zone_subtype: '<b>SUB</b> &amp; `code`',
      in_sfha: true,
      depth: 3,
      length_unit: 'Feet\\*1*',
      velocity: 4,
      velocity_unit: 'ft/s #1',
      firm_panel: '*05107C0001A*',
      panel_effective_date: '2024-01-01',
      map_revisions: [
        { case_number: '[24-01-0001P](x)', effective_date: '2024-02-01', status: '*Effective*' },
      ],
      community_id: '050001',
      community_name: '**COUNTY** &amp; <i>PARISH</i>',
    });

    const text = textContent(femaGetFloodZone.format!(sample));
    const parsed = renderedText(text).join('\n');
    for (const value of [
      '100 *MAIN* [ST](https://example.com)',
      '<b>SUB</b> &amp; `code`',
      'Feet\\*1*',
      'ft/s #1',
      '*05107C0001A*',
      '[24-01-0001P](x)',
      '*Effective*',
      '**COUNTY** &amp; <i>PARISH</i>',
    ]) {
      expect(parsed).toContain(value);
    }
  });

  it.each(['line1\nline2', ' leading ', '\u0000', '\n```\n~~~~\n'])(
    'falls back to complete collision-safe JSON fence for %j',
    (tricky) => {
      const sample = femaGetFloodZone.output.parse({
        mapped: true,
        coordinates: { latitude: 26.45, longitude: -81.95 },
        flood_zone: 'AE',
        community_name: tricky,
      });

      const text = textContent(femaGetFloodZone.format!(sample));
      expect(jsonFallback(text)).toEqual(sample);
    },
  );
});
