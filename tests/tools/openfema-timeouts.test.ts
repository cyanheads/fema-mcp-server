/**
 * @fileoverview OpenFEMA timeout recovery through the real HTTP and retry layers.
 * @module tests/tools/openfema-timeouts
 */

import { CanvasRegistry, DataCanvas, DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as config from '@/config/server-config.js';
import { femaDisasterResource } from '@/mcp-server/resources/definitions/fema-disaster.resource.js';
import { femaGetDisaster } from '@/mcp-server/tools/definitions/fema-get-disaster.tool.js';
import { femaGetHousingAssistance } from '@/mcp-server/tools/definitions/fema-get-housing-assistance.tool.js';
import { femaGetPublicAssistance } from '@/mcp-server/tools/definitions/fema-get-public-assistance.tool.js';
import { femaQueryDataset } from '@/mcp-server/tools/definitions/fema-query-dataset.tool.js';
import { femaSearchDisasters } from '@/mcp-server/tools/definitions/fema-search-disasters.tool.js';
import { femaSearchNfip } from '@/mcp-server/tools/definitions/fema-search-nfip.tool.js';
import { setCanvas } from '@/services/canvas/canvas-accessor.js';
import { initOpenFemaService } from '@/services/openfema/openfema-service.js';
import { catalogResponse, envelopeResponse, htmlResponse } from '../helpers/openfema-fixtures.js';

const fetchMock = vi.fn();
const nfip = { state: 'TX', zip_code: '78703', limit: 10 };
const policies = { dataset: 'NfipPolicies', limit: 1 };

function stall(_url: string, { signal }: RequestInit) {
  return new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

beforeEach(() => {
  vi.spyOn(config, 'getServerConfig').mockReturnValue({
    ...config.getServerConfig(),
    requestTimeoutMs: 12345,
  });
  initOpenFemaService({} as AppConfig, {} as StorageService);
  vi.stubGlobal('fetch', fetchMock.mockReset().mockImplementation(stall));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setCanvas(undefined);
});

it('keeps a cold catalog timeout distinct from a data timeout', async () => {
  vi.useFakeTimers();
  const pending = runToolContract(femaQueryDataset, policies);
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { reason: 'catalog_unavailable' } },
  });
  expect(JSON.stringify(result.content)).toContain('catalog_unavailable');
});

it('preserves cancellation even when the caller aborts with a TimeoutError', async () => {
  const caller = new AbortController();
  const pending = runToolContract(femaSearchNfip, nfip, { context: { signal: caller.signal } });
  caller.abort(new DOMException('cancelled', 'TimeoutError'));
  const result = await pending;
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
  expect(JSON.stringify(result.content)).not.toContain('retry_deadline_exceeded');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('retains the generic page and continuation after a later timeout', async () => {
  vi.useFakeTimers();
  fetchMock.mockResolvedValueOnce(catalogResponse()).mockResolvedValueOnce(
    envelopeResponse(
      'NfipPolicies',
      Array.from({ length: 500 }, (_, id) => ({ id })),
      502,
    ),
  );
  const pending = runToolContract(femaQueryDataset, { ...policies, limit: 502 });
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(result.structuredContent).toMatchObject({
    next_offset: 500,
    notice: expect.stringContaining('continue with offset 500'),
  });
  expect(JSON.stringify(result.content)).toContain('continue with offset 500');
});

it('discloses unavailable county coverage without losing the primary result', async () => {
  vi.useFakeTimers();
  const primary = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(primary.promise);
  const pending = runToolContract(femaSearchNfip, { ...nfip, county_code: '201' });
  await vi.advanceTimersByTimeAsync(2001);
  primary.resolve(envelopeResponse('NfipClaims', [], 0));
  const result = await pending;
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(result.structuredContent).toMatchObject({
    total_count: 0,
    notice: expect.stringContaining('was not checked'),
  });
  expect(JSON.stringify(result.content)).toContain('was not checked');
});

it.each([
  ['NfipClaims', 'ZIP', () => runToolContract(femaSearchNfip, nfip)],
  ['NfipPolicies', 'filter', () => runToolContract(femaQueryDataset, policies)],
  [
    'DisasterDeclarationsSummaries',
    'Retry',
    () => runToolContract(femaSearchDisasters, { state: 'TX' }),
  ],
  [
    'DisasterDeclarationsSummaries',
    'Retry',
    () => runToolContract(femaGetDisaster, { disaster_number: 4781 }),
  ],
  [
    'HousingAssistanceOwners',
    'ZIP',
    () => runToolContract(femaGetHousingAssistance, { disaster_number: 4781, type: 'owners' }),
  ],
  [
    'PublicAssistanceFundedProjectsDetails',
    'county',
    () => runToolContract(femaGetPublicAssistance, { state: 'TX' }),
  ],
] as const)(
  'names OpenFEMA and %s on both surfaces after the deadline',
  async (dataset, guidance, call) => {
    vi.useFakeTimers();
    if (dataset === 'NfipPolicies') fetchMock.mockResolvedValueOnce(catalogResponse());
    const pending = call();
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        message: expect.stringContaining(dataset),
        data: {
          deadlineMs: 12345,
          elapsedMs: 12345,
          retryAttempts: 1,
          retryable: true,
          reason: 'retry_deadline_exceeded',
          recovery: { hint: expect.stringContaining(guidance) },
        },
      },
    });
    for (const surface of [result.structuredContent, result.content]) {
      const text = JSON.stringify(surface);
      expect(text).toContain('OpenFEMA');
      expect(text).toContain(dataset);
      expect(text).toContain(guidance);
      expect(text).not.toMatch(/OpenFemaService|https?:/);
    }
  },
);

it('also reports a safe deadline on the declaration resource', async () => {
  vi.useFakeTimers();
  const ctx = createMockContext({ errors: femaDisasterResource.errors });
  const result = expect(
    femaDisasterResource.handler({ disasterNumber: '4781' }, ctx),
  ).rejects.toMatchObject({
    code: JsonRpcErrorCode.Timeout,
    message: expect.stringContaining('OpenFEMA'),
    data: { recovery: { hint: expect.stringContaining('Retry') } },
  });
  await Promise.all([vi.runAllTimersAsync(), result]);
});

it.each([408, 425, 504])(
  'keeps HTTP %i metadata and guidance after retry exhaustion',
  async (status) => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => htmlResponse(status));
    const pending = runToolContract(femaSearchNfip, nfip);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: { status, retryAttempts: 4, recovery: { hint: expect.stringContaining('ZIP') } },
      },
    });
    expect(JSON.stringify(result.content)).toContain('ZIP');
    expect(JSON.stringify(result)).not.toMatch(/OpenFemaService|https?:/);
  },
);

it('drops the new canvas before reporting a timeout on a later claims page', async () => {
  const provider = new DuckdbProvider({
    defaultRowLimit: 100,
    exportRootPath: '/tmp',
    memoryLimitMb: 128,
    schemaSniffRows: 10,
  });
  const canvas = new DataCanvas(provider, new CanvasRegistry(provider));
  setCanvas(canvas);
  const drop = vi.spyOn(canvas, 'drop');
  const ctx = createMockContext();
  fetchMock
    .mockResolvedValueOnce(
      envelopeResponse('NfipClaims', Array(5000).fill({ state: 'TX', yearOfLoss: 2017 }), 5001),
    )
    .mockResolvedValueOnce(new Response('', { status: 504, headers: { 'retry-after': '90' } }));
  try {
    const result = await runToolContract(femaSearchNfip, nfip);
    expect(drop).toHaveBeenCalledTimes(1);
    expect(canvas.countForTenant(ctx)).toBe(0);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: { status: 504, retryAfter: '90', recovery: { hint: expect.stringContaining('ZIP') } },
      },
    });
    expect(JSON.stringify(result.content)).toContain('ZIP');
    expect(JSON.stringify(result)).not.toMatch(/OpenFemaService|https?:/);
  } finally {
    await canvas.shutdown(ctx);
  }
}, 20000);
