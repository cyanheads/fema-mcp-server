/**
 * @fileoverview Tests for OpenFemaService at the network boundary — URL composition,
 * per-dataset version resolution from the OpenFEMA catalog, the catalog cache, and the
 * classification of OpenFEMA 400 bodies into the fema_query_dataset error contract.
 * `fetch` is stubbed with bodies captured from the live API; unrouted calls reject.
 * @module tests/services/openfema-service.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { femaGetDisaster } from '@/mcp-server/tools/definitions/fema-get-disaster.tool.js';
import { femaQueryDataset } from '@/mcp-server/tools/definitions/fema-query-dataset.tool.js';
import { initOpenFemaService, OpenFemaService } from '@/services/openfema/openfema-service.js';
import {
  CATALOG_ROWS,
  CATALOG_URL,
  calledUrls,
  catalogResponse,
  cdnBadRequestResponse,
  ERROR_BODIES,
  endpoint,
  envelopeResponse,
  htmlResponse,
  jsonResponse,
  routeFetch,
} from '../helpers/openfema-fixtures.js';

/** The recovery hint declared for a reason on the fema_query_dataset contract. */
function contractRecovery(reason: string): string {
  const entry = femaQueryDataset.errors?.find((e) => e.reason === reason);
  if (!entry) throw new Error(`test setup: no contract entry for reason "${reason}"`);
  return entry.recovery;
}

async function rejection(promise: Promise<unknown>): Promise<McpError> {
  try {
    await promise;
  } catch (error) {
    return error as McpError;
  }
  throw new Error('expected the call to reject');
}

const queryCtx = () => createMockContext({ errors: femaQueryDataset.errors });
const DDS = 'DisasterDeclarationsSummaries';
const FUNDING = 'FemaWebDisasterSummaries';

let fetchMock: Mock;
let svc: OpenFemaService;

beforeEach(() => {
  fetchMock = vi.fn().mockRejectedValue(new Error('unmocked fetch'));
  vi.stubGlobal('fetch', fetchMock);
  svc = new OpenFemaService({} as unknown as AppConfig, {} as unknown as StorageService);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('convenience fetchers', () => {
  it('reads v1 funding beside the declaration without looking up dataset versions', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [{ disasterNumber: 4332 }], 1)],
        [
          endpoint(FUNDING, 1),
          () =>
            envelopeResponse(
              FUNDING,
              [{ totalAmountIhpApproved: 1656932722.84, paLoadDate: null }],
              1,
              'v1',
            ),
        ],
      ]),
    );
    initOpenFemaService({} as unknown as AppConfig, {} as unknown as StorageService);
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4332 });
    expect(result.structuredContent).toMatchObject({
      funding: { ihp_approved: 1656932722.84, pa_load_date: null },
    });
    const urls = calledUrls(fetchMock);
    expect(urls).toHaveLength(2);
    const funding = new URL(urls[1] ?? '');
    expect(funding.pathname).toBe('/api/open/v1/FemaWebDisasterSummaries');
    expect(funding.searchParams.get('$filter')).toBe('disasterNumber eq 4332');
    expect(funding.searchParams.get('$top')).toBe('1');
    expect(funding.searchParams.get('$select')?.split(',')).toEqual([
      'totalNumberIaApproved',
      'totalAmountIhpApproved',
      'totalAmountHaApproved',
      'totalAmountOnaApproved',
      'totalObligatedAmountPa',
      'totalObligatedAmountCatAb',
      'totalObligatedAmountCatC2g',
      'totalObligatedAmountHmgp',
      'iaLoadDate',
      'paLoadDate',
    ]);
  });

  it.each([
    { metadata: { count: 0 } },
    { FemaWebDisasterSummaries: [{ totalAmountIhpApproved: 'unavailable' }] },
  ])('preserves a declaration when the funding response is malformed: %j', async (body) => {
    fetchMock.mockImplementation(
      routeFetch([
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [{ disasterNumber: 4332 }], 1)],
        [endpoint(FUNDING, 1), () => jsonResponse(200, body)],
      ]),
    );
    initOpenFemaService({} as unknown as AppConfig, {} as unknown as StorageService);
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4332 });
    expect(result.structuredContent).not.toHaveProperty('funding');
    expect(result.structuredContent).toMatchObject({
      disaster_number: 4332,
      notice: expect.stringContaining('funding summary could not be read'),
    });
  });
  it.each([429, 503])('does not retry an auxiliary NFIP count after HTTP %s', async (status) => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(new Response('unavailable', { status }));
    const result = rejection(
      svc.countNfipMissingCounty(
        "state eq 'TX' and countyCode eq null",
        createMockContext(),
        new AbortController().signal,
      ),
    );
    await vi.runAllTimersAsync();
    expect((await result).data?.status).toBe(status);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([{ NfipClaims: [] }, null, 5])(
    'does not turn unusable auxiliary count metadata %j into zero coverage',
    async (body) => {
      fetchMock.mockResolvedValue(jsonResponse(200, body));
      await expect(
        svc.countNfipMissingCounty(
          "state eq 'TX' and countyCode eq null",
          createMockContext(),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: expect.stringContaining('coverage count'),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [
      'NFIP count',
      (service: OpenFemaService) =>
        service.countNfipMissingCounty(
          "state eq 'TX' and countyCode eq null",
          createMockContext(),
          new AbortController().signal,
        ),
    ],
    [
      'disaster funding',
      (service: OpenFemaService) =>
        service.fetchDisasterFunding(4332, createMockContext(), new AbortController().signal),
    ],
  ] as const)(
    'bounds the auxiliary %s response body at two seconds and stops its I/O',
    async (_name, read) => {
      vi.useFakeTimers();
      let stopped = false;
      fetchMock.mockImplementation((_url, options: RequestInit) =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{'));
                options.signal?.addEventListener(
                  'abort',
                  () => {
                    stopped = true;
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
      const result = rejection(read(svc)).then((error) => {
        settled = true;
        return error;
      });
      await vi.advanceTimersByTimeAsync(1999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(stopped).toBe(true);
      expect(await result).toMatchObject({
        code: JsonRpcErrorCode.Timeout,
        message: expect.stringContaining('timed out'),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('cancels auxiliary NFIP count I/O immediately on its supplied signal', async () => {
    const abort = new AbortController();
    let stopped = false;
    fetchMock.mockImplementation(
      (_url, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            'abort',
            () => {
              stopped = true;
              reject(options.signal?.reason);
            },
            { once: true },
          );
        }),
    );
    const result = rejection(
      svc.countNfipMissingCounty(
        "state eq 'TX' and countyCode eq null",
        createMockContext(),
        abort.signal,
      ),
    );
    abort.abort();
    expect(await result).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('aborted'),
    });
    expect(stopped).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('cancels the backoff after a 503 before the rotated attempt starts (#50)', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    fetchMock.mockImplementation(() => Promise.resolve(new Response('down', { status: 503 })));
    initOpenFemaService({} as unknown as AppConfig, {} as unknown as StorageService);
    const pending = runToolContract(
      femaGetDisaster,
      { disaster_number: 4781 },
      { context: { signal: controller.signal } },
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    controller.abort();
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(JSON.stringify(result.content)).toMatch(/cancel|abort/i);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([429, 'transport'] as const)(
    'keeps the original URL on %s retries (#50)',
    async (failure) => {
      vi.useFakeTimers();
      fetchMock.mockImplementationOnce(() =>
        failure === 'transport'
          ? Promise.reject(new TypeError('fetch failed'))
          : Promise.resolve(new Response('rate limited', { status: failure })),
      );
      fetchMock.mockImplementation(() => Promise.resolve(envelopeResponse(DDS, [], 0)));
      const pending = svc.fetchDisasters({ top: 1, skip: 0 }, createMockContext());
      await vi.runAllTimersAsync();
      expect(await pending).toEqual({ rows: [], count: 0 });
      const urls = calledUrls(fetchMock);
      expect(urls).toHaveLength(2);
      expect(urls[1]).toBe(urls[0]);
    },
  );

  it.each([{}, { top: 1, skip: 0 }])(
    'exhausts persistent 503 within four attempts: %j (#50)',
    async (opts) => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(() =>
        Promise.resolve(new Response('unavailable', { status: 503 })),
      );
      const pending = rejection(svc.fetchDisasters(opts, createMockContext()));
      await vi.runAllTimersAsync();
      expect((await pending).data).toMatchObject({ status: 503, retryAttempts: 4 });
      const urls = calledUrls(fetchMock);
      expect(urls).toHaveLength(4);
      if (Object.keys(opts).length === 0) expect(new Set(urls).size).toBe(1);
      else expect(new Set(urls).size).toBe(3);
    },
  );

  it('recovers from a URL-keyed 503 with identical encoded query parts (#50)', async () => {
    vi.useFakeTimers();
    let firstUrl: string | undefined;
    fetchMock.mockImplementation((url: string) => {
      firstUrl ??= url;
      return Promise.resolve(
        url === firstUrl
          ? new Response('unavailable', { status: 503 })
          : envelopeResponse(DDS, [{ disasterNumber: 4781 }], 9),
      );
    });
    const pending = svc
      .fetchDisasters({ filter: "state eq 'TX'", top: 5, skip: 10 }, createMockContext())
      .catch((error) => error);
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ rows: [{ disasterNumber: 4781 }], count: 9 });
    const urls = calledUrls(fetchMock);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toBe(
      "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries?%24inlinecount=allpages&%24filter=state%20eq%20'TX'&%24top=5&%24skip=10",
    );
    expect(urls[1]).not.toBe(urls[0]);
    expect(urls.map((url) => url.split('?')[1]?.split('&').sort())).toEqual([
      urls[0]?.split('?')[1]?.split('&').sort(),
      urls[0]?.split('?')[1]?.split('&').sort(),
    ]);
  });

  it('composes a %24-encoded OData URL for the pinned entity and version', async () => {
    fetchMock.mockImplementation(
      routeFetch([[endpoint(DDS, 2), () => envelopeResponse(DDS, [{ disasterNumber: 4781 }], 9)]]),
    );
    const result = await svc.fetchDisasters(
      { filter: "state eq 'TX'", orderby: 'declarationDate desc', top: 5, skip: 10 },
      createMockContext(),
    );
    expect(result).toEqual({ rows: [{ disasterNumber: 4781 }], count: 9 });
    expect(calledUrls(fetchMock)).toEqual([
      "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries?%24inlinecount=allpages&%24filter=state%20eq%20'TX'&%24orderby=declarationDate%20desc&%24top=5&%24skip=10",
    ]);
  });

  it('requests each pinned entity and version without reading the catalog', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [])],
        [
          endpoint('PublicAssistanceFundedProjectsDetails', 2),
          () => envelopeResponse('PublicAssistanceFundedProjectsDetails', []),
        ],
        [
          endpoint('HousingAssistanceOwners', 2),
          () => envelopeResponse('HousingAssistanceOwners', []),
        ],
        [
          endpoint('HousingAssistanceRenters', 2),
          () => envelopeResponse('HousingAssistanceRenters', []),
        ],
        [endpoint('NfipClaims', 3), () => envelopeResponse('NfipClaims', [], 0, 'v3')],
      ]),
    );
    const ctx = createMockContext();
    await svc.fetchDisasters({ top: 1 }, ctx);
    await svc.fetchPaProjects({ top: 1 }, ctx);
    await svc.fetchHousingAssistance('HousingAssistanceOwners', { top: 1 }, ctx);
    await svc.fetchHousingAssistance('HousingAssistanceRenters', { top: 1 }, ctx);
    await svc.fetchNfipClaims({ top: 1 }, ctx);
    const urls = calledUrls(fetchMock);
    expect(urls.map((u) => u.slice(0, u.indexOf('?')))).toEqual([
      'https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries',
      'https://www.fema.gov/api/open/v2/PublicAssistanceFundedProjectsDetails',
      'https://www.fema.gov/api/open/v2/HousingAssistanceOwners',
      'https://www.fema.gov/api/open/v2/HousingAssistanceRenters',
      'https://www.fema.gov/api/open/v3/NfipClaims',
    ]);
    expect(urls.some((u) => u.startsWith(CATALOG_URL))).toBe(false);
  });

  it('reads NFIP claims from the NfipClaims v3 envelope (live row shape)', async () => {
    const row = {
      state: 'TX',
      countyCode: '48201',
      reportedZipCode: '77008',
      dateOfLoss: '2026-08-28T00:00:00.000Z',
      yearOfLoss: 2026,
      amountPaidOnBuildingClaim: null,
      ratedFloodZone: 'AE',
      causeOfDamage: '4',
      occupancyType: 11,
      id: 7375147,
    };
    fetchMock.mockImplementation(
      routeFetch([
        [endpoint('NfipClaims', 3), () => envelopeResponse('NfipClaims', [row], 58004, 'v3')],
      ]),
    );
    const result = await svc.fetchNfipClaims(
      {
        filter: "state eq 'TX' and countyCode eq '48201' and yearOfLoss ge 2017",
        orderby: 'dateOfLoss desc',
        top: 1,
      },
      createMockContext(),
    );
    expect(result).toEqual({ rows: [row], count: 58004 });
    expect(calledUrls(fetchMock)[0]).toContain('/api/open/v3/NfipClaims?');
    expect(calledUrls(fetchMock)[0]).not.toContain('FimaNfipClaims');
  });

  it('reads metadata.DeprecationInformation into deprecation, trimmed, dropping a null replacement (#51)', async () => {
    const serve = (dep: unknown) =>
      fetchMock.mockImplementation(
        routeFetch([
          [
            endpoint('NfipClaims', 3),
            () =>
              jsonResponse(200, {
                metadata: { count: 56_410, entityname: 'NfipClaims', DeprecationInformation: dep },
                NfipClaims: [],
              }),
          ],
        ]),
      );
    serve({
      depDate: '2026-10-15T00:00:00.000Z',
      depApiMessage: 'Combined with the HMA Subapplications dataset.  ',
      depNewUrl: 'https://www.fema.gov/openfema-data-page/hma-subapplications-v2',
      depWebMessage: 'Web text.',
    });
    expect(await svc.fetchNfipClaims({ top: 1 }, createMockContext())).toEqual({
      rows: [],
      count: 56_410,
      deprecation: {
        date: '2026-10-15T00:00:00.000Z',
        message: 'Combined with the HMA Subapplications dataset.',
        replacementUrl: 'https://www.fema.gov/openfema-data-page/hma-subapplications-v2',
      },
    });
    serve({
      depDate: '2026-11-09T00:00:00.000Z',
      depApiMessage: null,
      depNewUrl: null,
      depWebMessage: 'Frozen.',
    });
    expect((await svc.fetchNfipClaims({ top: 1 }, createMockContext())).deprecation).toEqual({
      date: '2026-11-09T00:00:00.000Z',
      message: 'Frozen.',
    });
    serve({ depDate: null, depApiMessage: '  ', depNewUrl: null });
    expect(await svc.fetchNfipClaims({ top: 1 }, createMockContext())).not.toHaveProperty(
      'deprecation',
    );
  });

  it('fails non-retryable HTTP responses once without exposing the query URL', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response('not implemented', { status: 501 })),
    );
    const result = svc
      .fetchDisasters({ filter: "secret eq 'private'" }, createMockContext())
      .catch((error) => error);
    await vi.runAllTimersAsync();
    const error = await result;
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({ retryable: false });
    expect(error.data).not.toHaveProperty('url');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bounds a stalled response body with the total request deadline', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url, options: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{'));
              options.signal?.addEventListener(
                'abort',
                () => controller.error(options.signal?.reason),
                { once: true },
              );
            },
          }),
        ),
      ),
    );
    let settled = false;
    const result = svc.fetchDisasters({}, createMockContext()).catch((error) => {
      settled = true;
      return error;
    });
    await vi.advanceTimersByTimeAsync(30001);
    expect(settled).toBe(true);
    const error = await result;
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error.data.reason).toBe('retry_deadline_exceeded');
  });

  it('ends a disaster request at a caller deadline shorter than the configured timeout', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url, options: RequestInit) =>
        new Promise((_resolve, reject) =>
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          }),
        ),
    );
    let settled = false;
    const result = svc
      .fetchDisasters({}, createMockContext(), { deadlineMs: 5_000 })
      .catch((error) => {
        settled = true;
        return error;
      });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(settled).toBe(true);
    const error = await result;
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error.data).toMatchObject({ reason: 'retry_deadline_exceeded', deadlineMs: 5_000 });
  });

  it('ends a disaster request the moment its caller signal aborts, without a retry', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url, options: RequestInit) =>
        new Promise((_resolve, reject) =>
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          }),
        ),
    );
    const controller = new AbortController();
    const ctx = createMockContext();
    let settled = false;
    const result = svc.fetchDisasters({}, ctx, { signal: controller.signal }).catch((error) => {
      settled = true;
      return error;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe(false);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    const error = await result;
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The caller signal is the request's own: the context's signal stays live.
    expect(ctx.signal.aborted).toBe(false);
  });

  it('maps an HTML 404 and an HTML 400 to unknown_dataset', async () => {
    fetchMock.mockImplementationOnce(() => Promise.resolve(htmlResponse(404)));
    fetchMock.mockImplementationOnce(() => Promise.resolve(htmlResponse(400)));
    for (const _ of [404, 400]) {
      const error = await rejection(svc.fetchDisasters({ top: 1 }, createMockContext()));
      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data).toMatchObject({ reason: 'unknown_dataset', dataset: DDS });
      expect(error.message).toBe(`Dataset "${DDS}" was not found at OpenFEMA.`);
      expect(error.message).not.toContain('HTML');
    }
  });

  it('keeps the framework classification for a non-JSON 400 body', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response('bad request', { status: 400, headers: { 'content-type': 'text/plain' } }),
      ),
    );
    const error = await rejection(svc.fetchDisasters({ top: 1 }, createMockContext()));
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data).not.toHaveProperty('reason');
  });

  it('reports an out-of-range disaster number from any tool with the FEMA range sentence', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(400, ERROR_BODIES.filterDisasterNumberOverflow)),
    );
    const error = await rejection(
      svc.fetchPaProjects({ filter: 'disasterNumber eq 40000' }, createMockContext()),
    );
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).toBe('Disaster number is outside the valid FEMA range (1–32767).');
    expect(error.data).toMatchObject({ reason: 'invalid_filter', code: 'OF_OQP_002' });
  });
});

describe('oversized and over-nested requests (#48)', () => {
  /** A `substringof` filter whose `fetchDisasters({ filter, top: 1 })` URL is `length` characters. */
  function filterOfUrlLength(length: number): string {
    const filter = (n: number) => `substringof('${'a'.repeat(n)}',designatedArea)`;
    const base = `${endpoint(DDS, 2)}%24inlinecount=allpages&%24filter=${encodeURIComponent(filter(0))}&%24top=1`;
    return filter(length - base.length);
  }

  const orChain = (n: number) =>
    Array.from({ length: n }, (_, i) => `disasterNumber eq ${4000 + i}`).join(' or ');

  it.each([
    [8_000, 'unknown_dataset'],
    [8_001, 'request_too_long'],
  ])('an HTML 400 for a %i-character URL → %s', async (length, reason) => {
    fetchMock.mockImplementation(() => Promise.resolve(cdnBadRequestResponse()));
    const error = await rejection(
      svc.fetchDisasters({ filter: filterOfUrlLength(length), top: 1 }, createMockContext()),
    );
    expect(calledUrls(fetchMock).map((url) => url.length)).toEqual([length]);
    expect(error.data).toMatchObject({ reason });
  });

  it('a URL past the CDN limit → request_too_long naming its length and the limit, not retried', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(cdnBadRequestResponse()));
    const error = await rejection(
      svc.fetchDisasters({ filter: filterOfUrlLength(15_138), top: 1 }, createMockContext()),
    );
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data).toEqual({ reason: 'request_too_long', urlLength: 15_138 });
    expect(error.message).toBe(
      'OpenFEMA refused the request: its URL is 15,138 characters long, past the roughly 8,900 characters OpenFEMA accepts.',
    );
    expect(error.message).not.toMatch(/Bad Request|not found|catalog/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [8_001, '8,001', 'close to'],
    [8_900, '8,900', 'close to'],
    [8_901, '8,901', 'past'],
  ])(
    'a refused URL of %i characters is reported as %s characters, %s the roughly 8,900 accepted',
    async (length, shown, relation) => {
      fetchMock.mockImplementation(() => Promise.resolve(cdnBadRequestResponse()));
      const error = await rejection(
        svc.fetchDisasters({ filter: filterOfUrlLength(length), top: 1 }, createMockContext()),
      );
      expect(error.data).toEqual({ reason: 'request_too_long', urlLength: length });
      expect(error.message).toBe(
        `OpenFEMA refused the request: its URL is ${shown} characters long, ${relation} the roughly 8,900 characters OpenFEMA accepts.`,
      );
    },
  );

  it('a long URL to a catalog-listed dataset carries the request_too_long contract hint', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => cdnBadRequestResponse()],
      ]),
    );
    const error = await rejection(
      svc.fetchDataset(DDS, { filter: filterOfUrlLength(15_138), top: 1 }, queryCtx()),
    );
    expect(error.data).toMatchObject({
      reason: 'request_too_long',
      recovery: { hint: contractRecovery('request_too_long') },
    });
    expect(contractRecovery('request_too_long')).toMatch(/in \(/);
  });

  it('a listed dataset that answers a long URL with its 404 page is still dataset_not_served', async () => {
    const dataset = 'PublicAssistanceProjectsStatus';
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(dataset, 1), () => htmlResponse(404)],
      ]),
    );
    const error = await rejection(
      svc.fetchDataset(dataset, { filter: 'x'.repeat(9_000), top: 1 }, queryCtx()),
    );
    expect(error.data).toMatchObject({ reason: 'dataset_not_served', dataset });
  });

  it('a filter past the nesting limit → filter_too_complex naming the limit, no upstream text', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.filterTooDeep)],
      ]),
    );
    const error = await rejection(svc.fetchDataset(DDS, { filter: orChain(100) }, queryCtx()));
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data).toEqual({
      reason: 'filter_too_complex',
      code: 'OF_OQP_000',
      recovery: { hint: contractRecovery('filter_too_complex') },
    });
    expect(error.message).toBe(
      'Invalid filter: the expression nests more than 100 levels deep, the most OpenFEMA allows. Every and/or adds a level, so a filter holds at most about 90 chained comparisons.',
    );
    expect(error.message).not.toMatch(/Query too complex|could not parse|quote/i);
    expect(contractRecovery('filter_too_complex')).toMatch(/in \(/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('every convenience fetcher inherits filter_too_complex', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(400, ERROR_BODIES.filterTooDeep)),
    );
    const error = await rejection(
      svc.fetchPaProjects({ filter: orChain(100) }, createMockContext()),
    );
    expect(error.data).toMatchObject({ reason: 'filter_too_complex', code: 'OF_OQP_000' });
  });

  it('an OF_OQP_000 with any other message keeps the parse-error classification', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse(400, {
          error: [{ ...ERROR_BODIES.filterTooDeep.error[0], message: 'Something else' }],
        }),
      ),
    );
    const error = await rejection(svc.fetchDisasters({ filter: 'x eq 1' }, createMockContext()));
    expect(error.data).toMatchObject({ reason: 'invalid_filter' });
    expect(error.message).toBe('Invalid filter: OpenFEMA could not parse the expression.');
  });
});

describe('fetchDataset — OpenFEMA 400 classification', () => {
  /** Route the catalog plus a 400 body for the DisasterDeclarationsSummaries data request. */
  function reject400(body: unknown) {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, body)],
      ]),
    );
  }

  /** Invariants every classified 400 keeps (#4, #2, #15). */
  function expectSanitized(error: McpError) {
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).not.toMatch(/at \d+/);
    expect(error.message).not.toContain('[undefined]');
    expect(error.message).not.toMatch(/Int32|Int16|Int64|SByte|Byte\b/);
    expect(error.data).not.toHaveProperty('name');
  }

  it('an unknown select field → invalid_select naming select and the field', async () => {
    reject400(ERROR_BODIES.selectUnknownField);
    const error = await rejection(
      svc.fetchDataset(DDS, { select: 'disasterNumber,bogusField', top: 1 }, queryCtx()),
    );
    expectSanitized(error);
    expect(error.data).toMatchObject({
      reason: 'invalid_select',
      code: 'OF_OQP_003',
      recovery: { hint: contractRecovery('invalid_select') },
    });
    expect(error.message).toContain('select');
    expect(error.message).toContain('"bogusField"');
    expect(error.message).not.toContain('filter');
  });

  it('an unknown orderby field → invalid_orderby naming orderby and the field', async () => {
    reject400(ERROR_BODIES.orderbyUnknownField);
    const error = await rejection(
      svc.fetchDataset(DDS, { orderby: 'bogusField desc', top: 1 }, queryCtx()),
    );
    expectSanitized(error);
    expect(error.data).toMatchObject({
      reason: 'invalid_orderby',
      code: 'OF_OQP_001',
      recovery: { hint: contractRecovery('invalid_orderby') },
    });
    expect(error.message).toContain('orderby');
    expect(error.message).toContain('"bogusField"');
    expect(error.message).not.toContain('filter');
  });

  it('an unknown filter field → invalid_filter naming the field, with quoting guidance', async () => {
    reject400(ERROR_BODIES.filterUnknownField);
    const error = await rejection(
      svc.fetchDataset(DDS, { filter: 'bogusField eq 1', top: 1 }, queryCtx()),
    );
    expectSanitized(error);
    expect(error.data).toMatchObject({
      reason: 'invalid_filter',
      code: 'OF_OQP_002',
      recovery: { hint: contractRecovery('invalid_filter') },
    });
    expect(error.message).toContain('filter');
    expect(error.message).toContain('"bogusField"');
    expect(contractRecovery('invalid_filter')).toMatch(/single quotes/);
  });

  it('an unquoted string value reads as an unknown field and names it', async () => {
    reject400(ERROR_BODIES.filterUnquotedString);
    const error = await rejection(
      svc.fetchDataset(DDS, { filter: 'state eq TX', top: 1 }, queryCtx()),
    );
    expectSanitized(error);
    expect(error.data).toMatchObject({ reason: 'invalid_filter' });
    expect(error.message).toContain('"TX"');
    expect(error.message).toMatch(/quote/i);
  });

  it('an Int16 overflow on a non-disaster field names that field, not the disaster number', async () => {
    reject400(ERROR_BODIES.filterFyDeclaredOverflow);
    const error = await rejection(
      svc.fetchDataset(DDS, { filter: 'fyDeclared eq 40000', top: 1 }, queryCtx()),
    );
    expectSanitized(error);
    expect(error.data).toMatchObject({ reason: 'invalid_filter', code: 'OF_OQP_002' });
    expect(error.message).toContain('"fyDeclared"');
    expect(error.message).toContain('32767');
    expect(error.message).not.toMatch(/disaster number/i);
  });

  it('an Int16 overflow on a nullable field is still reported as a range error', async () => {
    reject400(ERROR_BODIES.filterYearOfLossOverflow);
    const error = await rejection(
      svc.fetchDataset(DDS, { filter: 'yearOfLoss eq 40000', top: 1 }, queryCtx()),
    );
    expectSanitized(error);
    expect(error.message).toContain('"yearOfLoss"');
    expect(error.message).toContain('32767');
  });

  it('disasterNumber overflow keeps the FEMA range sentence', async () => {
    reject400(ERROR_BODIES.filterDisasterNumberOverflow);
    const error = await rejection(
      svc.fetchDataset(DDS, { filter: 'disasterNumber eq 32768', top: 1 }, queryCtx()),
    );
    expectSanitized(error);
    expect(error.message).toBe('Disaster number is outside the valid FEMA range (1–32767).');
    expect(error.data).toMatchObject({
      reason: 'invalid_filter',
      recovery: { hint: contractRecovery('invalid_filter') },
    });
  });

  it.each([
    ['a number compared with a text field', ERROR_BODIES.filterNumberForText, 'state', /quote/i],
    [
      'a string compared with a numeric field',
      ERROR_BODIES.filterTextForNumber,
      'disasterNumber',
      /unquoted number/i,
    ],
    [
      'a number compared with a date field',
      ERROR_BODIES.filterNumberForDate,
      'declarationDate',
      /ISO 8601/,
    ],
    [
      'a number too large for Byte compared with a text field',
      ERROR_BODIES.filterLargeNumberForText,
      'state',
      /quote/i,
    ],
    [
      'a number too large for Byte compared with a true/false field',
      ERROR_BODIES.filterLargeNumberForBoolean,
      'iaProgramDeclared',
      /true or false/,
    ],
    ['a number compared with a GUID field', ERROR_BODIES.filterNumberForGuid, 'id', /GUID/],
    [
      'a decimal compared with an integer field',
      ERROR_BODIES.filterDecimalForInteger,
      'fyDeclared',
      /whole number/i,
    ],
  ])(
    '%s → a type message keyed on the field, never a range message',
    async (_label, body, field, guidance) => {
      reject400(body);
      const error = await rejection(svc.fetchDataset(DDS, { filter: 'x', top: 1 }, queryCtx()));
      expectSanitized(error);
      expect(error.data).toMatchObject({ reason: 'invalid_filter', code: 'OF_OQP_002' });
      expect(error.message).toContain(`"${field}"`);
      expect(error.message).toMatch(guidance);
      expect(error.message).not.toMatch(/outside the/);
    },
  );

  it.each([
    [
      'a quoted value that is not a date',
      ERROR_BODIES.filterInvalidDate,
      'declarationDate',
      /ISO 8601/,
    ],
    ['a quoted value that is not a GUID', ERROR_BODIES.filterInvalidUuid, 'id', /GUID/],
  ])(
    '%s → invalid_filter naming the field OpenFEMA names',
    async (_label, body, field, guidance) => {
      reject400(body);
      const error = await rejection(svc.fetchDataset(DDS, { filter: 'x', top: 1 }, queryCtx()));
      expectSanitized(error);
      expect(error.data).toMatchObject({
        reason: 'invalid_filter',
        code: 'OF_OQP_002',
        recovery: { hint: contractRecovery('invalid_filter') },
      });
      expect(error.message).toContain(`"${field}"`);
      expect(error.message).toMatch(guidance);
      expect(error.message).not.toMatch(/UUID|Invalid date/);
    },
  );

  it.each([
    [
      'filter',
      { filter: 'INVALID FILTER EXPRESSION' },
      ERROR_BODIES.untypedUnexpectedCharacter,
      'invalid_filter',
    ],
    ['select', { select: 'disasterNumber,,' }, ERROR_BODIES.untypedFailAtZero, 'invalid_select'],
    [
      'orderby',
      { orderby: 'declarationDate sideways' },
      ERROR_BODIES.untypedFailAtZero,
      'invalid_orderby',
    ],
  ])(
    'an untyped parser error with only %s supplied takes that reason',
    async (param, opts, body, reason) => {
      reject400(body);
      const error = await rejection(svc.fetchDataset(DDS, { ...opts, top: 1 }, queryCtx()));
      expectSanitized(error);
      expect(error.data).toMatchObject({ reason, recovery: { hint: contractRecovery(reason) } });
      expect(error.data).not.toHaveProperty('code');
      expect(error.message).toContain(param);
    },
  );

  it('an untyped parser error with several expressions supplied → invalid_odata_syntax naming each', async () => {
    reject400(ERROR_BODIES.untypedFailAtZero);
    const error = await rejection(
      svc.fetchDataset(
        DDS,
        { filter: 'INVALID FILTER EXPRESSION', select: 'disasterNumber,,', orderby: 'x', top: 1 },
        queryCtx(),
      ),
    );
    expectSanitized(error);
    expect(error.data).toMatchObject({
      reason: 'invalid_odata_syntax',
      recovery: { hint: contractRecovery('invalid_odata_syntax') },
    });
    expect(error.data).not.toHaveProperty('code');
    for (const param of ['filter', 'select', 'orderby']) expect(error.message).toContain(param);
  });
});

describe('fetchDataset — catalog version resolution', () => {
  /**
   * Route the catalog read plus one data request. The data route matches on its query prefix
   * (the catalog read sends `$select` there, a data request `$top`) and comes first, so an
   * `OpenFemaDataSets` data request is not answered as the catalog read.
   */
  function routeCatalogAnd(entity: string, version: number, rows: unknown[] = [{ id: 1 }]) {
    fetchMock.mockImplementation(
      routeFetch([
        [
          `${endpoint(entity, version)}%24inlinecount=allpages&%24top=`,
          () => envelopeResponse(entity, rows, rows.length, `v${version}`),
        ],
        [CATALOG_URL, () => catalogResponse()],
      ]),
    );
  }

  it.each([
    ['FemaWebDeclarationAreas', 1],
    ['PublicAssistanceApplicants', 1],
    ['IndividualAssistanceHousingRegistrantsLargeDisasters', 1],
    ['NfipClaims', 3],
    ['DisasterDeclarationsSummaries', 2],
    ['HazardMitigationGrantProgramDisasterSummaries', 3],
    ['OpenFemaDataSetFields', 1],
  ])('resolves %s to v%i', async (entity, version) => {
    routeCatalogAnd(entity, version);
    await expect(svc.fetchDataset(entity, { top: 1 }, queryCtx())).resolves.toEqual({
      rows: [{ id: 1 }],
      count: 1,
    });
    const urls = calledUrls(fetchMock);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toBe(
      'https://www.fema.gov/api/open/v1/OpenFemaDataSets?%24inlinecount=allpages&%24select=name%2Cversion%2CwebService%2CdataDictionary&%24top=1000',
    );
    expect(urls[1]?.startsWith(endpoint(entity, version))).toBe(true);
  });

  it('takes the highest listed version regardless of catalog order', async () => {
    const reversed = [...CATALOG_ROWS].reverse();
    const entity = 'HazardMitigationGrantProgramDisasterSummaries';
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse(reversed)],
        [endpoint(entity, 3), () => envelopeResponse(entity, [])],
      ]),
    );
    await svc.fetchDataset(entity, { top: 1 }, queryCtx());
    expect(calledUrls(fetchMock)[1]?.startsWith(endpoint(entity, 3))).toBe(true);
  });

  it.each([
    ['DataSetFields', 'the catalog name of the OpenFemaDataSetFields path'],
    ['DataSets', 'the catalog’s own entry'],
    ['OpenFemaDataSets', 'the catalog endpoint, listed as DataSets'],
  ])('resolves %s (%s) to v1 and reads the envelope keyed by that name', async (entity) => {
    routeCatalogAnd(entity, 1);
    await expect(svc.fetchDataset(entity, { top: 1 }, queryCtx())).resolves.toEqual({
      rows: [{ id: 1 }],
      count: 1,
    });
    expect(calledUrls(fetchMock)[1]?.startsWith(endpoint(entity, 1))).toBe(true);
  });

  it.each([
    ['datasetfields', 'DataSetFields'],
    ['openfemadatasets', 'OpenFemaDataSets'],
  ])(
    'suggests the catalog spelling %s → %s for a case-only mismatch on an alias',
    async (typed, suggested) => {
      fetchMock.mockImplementation(routeFetch([[CATALOG_URL, () => catalogResponse()]]));
      const error = await rejection(svc.fetchDataset(typed, { top: 1 }, queryCtx()));
      expect(error.data).toMatchObject({ reason: 'unknown_dataset' });
      expect(error.message).toContain(`"${suggested}"`);
      expect(calledUrls(fetchMock)).toHaveLength(1);
    },
  );

  it('a name absent from the catalog → unknown_dataset with no data request', async () => {
    fetchMock.mockImplementation(routeFetch([[CATALOG_URL, () => catalogResponse()]]));
    const error = await rejection(svc.fetchDataset('NotARealDataset123', { top: 1 }, queryCtx()));
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data).toMatchObject({
      reason: 'unknown_dataset',
      dataset: 'NotARealDataset123',
      recovery: { hint: contractRecovery('unknown_dataset') },
    });
    expect(error.message).toContain('NotARealDataset123');
    expect(error.message).not.toMatch(/\bv2\b/);
    expect(error.message).not.toContain('FimaNfipClaims');
    expect(calledUrls(fetchMock)).toEqual([
      expect.stringMatching(/^https:\/\/www\.fema\.gov\/api\/open\/v1\/OpenFemaDataSets\?/),
    ]);
  });

  it('suggests the catalog spelling for a case-only mismatch', async () => {
    fetchMock.mockImplementation(routeFetch([[CATALOG_URL, () => catalogResponse()]]));
    const error = await rejection(svc.fetchDataset('nfipclaims', { top: 1 }, queryCtx()));
    expect(error.data).toMatchObject({ reason: 'unknown_dataset' });
    expect(error.message).toContain('"NfipClaims"');
  });

  it.each([
    ['an HTML 404', () => htmlResponse(404)],
    ['an HTML 400', () => htmlResponse(400)],
    ['an HTML 200', () => htmlResponse(200)],
  ])(
    'a catalog-listed dataset whose endpoint answers %s → dataset_not_served, with no spelling advice',
    async (_label, respond) => {
      const dataset = 'PublicAssistanceProjectsStatus';
      fetchMock.mockImplementation(
        routeFetch([
          [CATALOG_URL, () => catalogResponse()],
          [endpoint(dataset, 1), respond],
        ]),
      );
      const error = await rejection(svc.fetchDataset(dataset, { top: 1 }, queryCtx()));
      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data).toMatchObject({
        reason: 'dataset_not_served',
        dataset,
        recovery: { hint: contractRecovery('dataset_not_served') },
      });
      expect(error.message).toContain(dataset);
      expect(error.message).toMatch(/catalog/);
      for (const text of [error.message, contractRecovery('dataset_not_served')]) {
        expect(text).not.toMatch(/spell|case-sensitive|Did you mean/i);
      }
      // Not retried: one catalog read, one data request.
      expect(calledUrls(fetchMock)).toHaveLength(2);
    },
  );

  it('an HTML 404 from OpenFemaDataSets, which the catalog lists only as DataSets → unknown_dataset', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [
          `${endpoint('OpenFemaDataSets', 1)}%24inlinecount=allpages&%24top=`,
          () => htmlResponse(404),
        ],
        [CATALOG_URL, () => catalogResponse()],
      ]),
    );
    const error = await rejection(svc.fetchDataset('OpenFemaDataSets', { top: 1 }, queryCtx()));
    expect(error.data).toMatchObject({ reason: 'unknown_dataset', dataset: 'OpenFemaDataSets' });
    expect(error.message).toBe('Dataset "OpenFemaDataSets" was not found at OpenFEMA.');
  });

  it('two calls inside one cache window make one catalog request', async () => {
    routeCatalogAnd(DDS, 2);
    const ctx = queryCtx();
    await svc.fetchDataset(DDS, { top: 1 }, ctx);
    await svc.fetchDataset(DDS, { top: 1 }, ctx);
    const catalogCalls = calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL));
    expect(catalogCalls).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('bounds the catalog wait by the remaining page budget without cancelling a sibling', async () => {
    const refresh = Promise.withResolvers<Response>();
    fetchMock
      .mockReturnValueOnce(refresh.promise)
      .mockImplementation(async () => envelopeResponse(DDS, [{ id: 1 }]));
    const deadline = new AbortController();
    const original = AbortSignal.timeout;
    const timer = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => (ms === 2000 ? deadline.signal : original(ms)));
    try {
      const pending = svc.fetchDataset(DDS, { top: 1 }, queryCtx(), { deadlineMs: 2000 });
      const sibling = svc.fetchDataset(DDS, { top: 1 }, queryCtx());
      deadline.abort(new DOMException('Page expired', 'TimeoutError'));
      refresh.resolve(catalogResponse());
      await expect(sibling).resolves.toMatchObject({ rows: [{ id: 1 }] });
      await expect(pending).rejects.toMatchObject({ data: { reason: 'catalog_unavailable' } });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      timer.mockRestore();
    }
  });

  it('concurrent calls during a refresh share one in-flight catalog request', async () => {
    let releaseCatalog!: () => void;
    const catalogGate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    fetchMock.mockImplementation(
      routeFetch([
        [
          CATALOG_URL,
          async () => {
            await catalogGate;
            return catalogResponse();
          },
        ],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [{ id: 1 }])],
        [endpoint('NfipClaims', 3), () => envelopeResponse('NfipClaims', [{ id: 2 }])],
      ]),
    );
    const first = svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    const second = svc.fetchDataset('NfipClaims', { top: 1 }, queryCtx());
    const third = svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    await Promise.resolve();
    releaseCatalog();
    await expect(Promise.all([first, second, third])).resolves.toHaveLength(3);
    const catalogCalls = calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL));
    expect(catalogCalls).toHaveLength(1);
  });

  it('refreshes the catalog once the 6-hour window has passed', async () => {
    vi.useFakeTimers();
    routeCatalogAnd(DDS, 2);
    await svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    vi.advanceTimersByTime(6 * 60 * 60 * 1000 - 1);
    await svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL))).toHaveLength(1);
    vi.advanceTimersByTime(2);
    await svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL))).toHaveLength(2);
  });

  it('a failed refresh reuses the previous map and backs off before trying again', async () => {
    vi.useFakeTimers();
    routeCatalogAnd(DDS, 2);
    await svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    vi.advanceTimersByTime(6 * 60 * 60 * 1000 + 1);

    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => new Response('upstream down', { status: 503 })],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [{ id: 9 }])],
      ]),
    );
    fetchMock.mockClear();
    await expect(svc.fetchDataset(DDS, { top: 1 }, queryCtx())).resolves.toEqual({
      rows: [{ id: 9 }],
      count: 1,
    });
    // One catalog attempt (no retries), then the data request against the previous map.
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL))).toHaveLength(1);

    await svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL))).toHaveLength(1);

    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    await svc.fetchDataset(DDS, { top: 1 }, queryCtx());
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL))).toHaveLength(2);
  });

  it('with no map yet, a failed catalog read is ServiceUnavailable and the next call retries', async () => {
    fetchMock.mockImplementation(
      routeFetch([[CATALOG_URL, () => new Response('upstream down', { status: 503 })]]),
    );
    const error = await rejection(svc.fetchDataset(DDS, { top: 1 }, queryCtx()));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({
      reason: 'catalog_unavailable',
      dataset: DDS,
      recovery: { hint: contractRecovery('catalog_unavailable') },
    });
    expect(calledUrls(fetchMock)).toHaveLength(1);

    routeCatalogAnd(DDS, 2);
    await expect(svc.fetchDataset(DDS, { top: 1 }, queryCtx())).resolves.toMatchObject({
      count: 1,
    });
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(CATALOG_URL))).toHaveLength(2);
  });

  it('treats a catalog with no usable rows as unavailable', async () => {
    fetchMock.mockImplementation(
      routeFetch([[CATALOG_URL, () => catalogResponse([{ name: 'X', version: 'two' }])]]),
    );
    const error = await rejection(svc.fetchDataset(DDS, { top: 1 }, queryCtx()));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({ reason: 'catalog_unavailable' });
  });
});

describe('fetchDataset — unknown-field schema lookup (#81)', () => {
  const FIELDS_URL = endpoint('OpenFemaDataSetFields', 1);
  const DDS_FIELDS_RAW = [
    { name: 'state' },
    { name: 'disasterNumber' },
    { name: 'declarationDate' },
    { name: 'state' },
    { name: '  ' },
    { name: null },
    { name: 42 },
  ];
  const DDS_FIELDS_SORTED = ['declarationDate', 'disasterNumber', 'state'];

  const fieldsResponse = (rows: readonly unknown[]) =>
    envelopeResponse('OpenFemaDataSetFields', [...rows], rows.length, 'v1');

  const fieldLookupUrls = () => calledUrls(fetchMock).filter((url) => url.startsWith(FIELDS_URL));

  it('characterization: non-unknown-field 400s issue zero OpenFemaDataSetFields requests', async () => {
    const cases: Array<[string, Record<string, string>, unknown]> = [
      ['Int16 overflow', { filter: 'fyDeclared eq 40000' }, ERROR_BODIES.filterFyDeclaredOverflow],
      [
        'invalid date',
        { filter: "declarationDate eq 'not-a-date'" },
        ERROR_BODIES.filterInvalidDate,
      ],
      ['untyped select syntax', { select: 'disasterNumber,,' }, ERROR_BODIES.untypedFailAtZero],
      ['filter_too_complex', { filter: 'a eq 1' }, ERROR_BODIES.filterTooDeep],
    ];
    for (const [_label, opts, body] of cases) {
      fetchMock.mockClear();
      fetchMock.mockImplementation(
        routeFetch([
          [CATALOG_URL, () => catalogResponse()],
          [endpoint(DDS, 2), () => jsonResponse(400, body)],
          [FIELDS_URL, () => fieldsResponse(DDS_FIELDS_RAW)],
        ]),
      );
      const local = new OpenFemaService(
        {} as unknown as AppConfig,
        {} as unknown as StorageService,
      );
      const error = await rejection(local.fetchDataset(DDS, { ...opts, top: 1 }, queryCtx()));
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data).not.toHaveProperty('availableFields');
      expect(fieldLookupUrls()).toHaveLength(0);
      expect(calledUrls(fetchMock)).toHaveLength(2);
    }
  });

  it.each([
    [
      'select',
      { select: 'disasterNumber,bogusField' },
      ERROR_BODIES.selectUnknownField,
      'invalid_select',
      'OF_OQP_003',
    ],
    [
      'filter',
      { filter: 'bogusField eq 1' },
      ERROR_BODIES.filterUnknownField,
      'invalid_filter',
      'OF_OQP_002',
    ],
    [
      'unquoted filter value',
      { filter: 'state eq TX' },
      ERROR_BODIES.filterUnquotedString,
      'invalid_filter',
      'OF_OQP_002',
    ],
    [
      'orderby',
      { orderby: 'bogusField desc' },
      ERROR_BODIES.orderbyUnknownField,
      'invalid_orderby',
      'OF_OQP_001',
    ],
  ] as const)(
    'enriches unknown %s field with deduplicated sorted fields and caches them',
    async (_label, opts, body, reason, code) => {
      fetchMock.mockImplementation(
        routeFetch([
          [CATALOG_URL, () => catalogResponse()],
          [endpoint(DDS, 2), () => jsonResponse(400, body)],
          [FIELDS_URL, () => fieldsResponse(DDS_FIELDS_RAW)],
        ]),
      );
      const first = await rejection(svc.fetchDataset(DDS, { ...opts, top: 1 }, queryCtx()));
      expect(first.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(first.data).toMatchObject({
        reason,
        code,
        availableFields: DDS_FIELDS_SORTED,
      });
      expect(first.message).toContain(
        `Available fields (${DDS_FIELDS_SORTED.length}): ${DDS_FIELDS_SORTED.join(', ')}.`,
      );
      const hint = (first.data?.recovery as { hint?: string } | undefined)?.hint ?? '';
      expect(hint).toContain('available fields listed above');
      expect(hint).not.toContain('limit 1');
      if (reason === 'invalid_filter') {
        expect(hint).toContain("state eq 'TX', not state eq TX");
      }

      // Cold: catalog + failing query + OpenFemaDataSetFields = 3 requests.
      expect(calledUrls(fetchMock)).toHaveLength(3);
      expect(fieldLookupUrls()).toHaveLength(1);
      const lookupUrl = new URL(fieldLookupUrls()[0] ?? '');
      expect(lookupUrl.pathname).toBe('/api/open/v1/OpenFemaDataSetFields');
      expect(lookupUrl.searchParams.get('$filter')).toBe(
        "openFemaDataSet eq 'DisasterDeclarationsSummaries' and datasetVersion eq 2",
      );
      expect(lookupUrl.searchParams.get('$select')).toBe('name');
      expect(lookupUrl.searchParams.get('$top')).toBe('1000');

      // Mutating the returned array must not corrupt the cached list.
      const returnedFields = first.data?.availableFields;
      if (!Array.isArray(returnedFields)) throw new Error('expected availableFields array');
      returnedFields.push('corrupted');

      // Second unknown-field call on the same dataset hits the cache: 1 failing query, 0 field lookups.
      const second = await rejection(
        svc.fetchDataset(DDS, { orderby: 'bogusField desc', top: 1 }, queryCtx()),
      );
      expect(second.data?.availableFields).toEqual(DDS_FIELDS_SORTED);
      expect(calledUrls(fetchMock)).toHaveLength(4);
      expect(fieldLookupUrls()).toHaveLength(1);
    },
  );

  it('filters multi-version datasets by resolved datasetVersion', async () => {
    const rows = [
      ...CATALOG_ROWS,
      {
        name: 'MissionAssignments',
        version: 2,
        webService: 'https://www.fema.gov/api/open/v2/MissionAssignments',
      },
      {
        name: 'MissionAssignments',
        version: 3,
        webService: 'https://www.fema.gov/api/open/v3/MissionAssignments',
      },
    ];
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse(rows)],
        [
          endpoint('MissionAssignments', 3),
          () => jsonResponse(400, ERROR_BODIES.selectUnknownField),
        ],
        [
          FIELDS_URL,
          (url) => {
            const filter = new URL(url).searchParams.get('$filter');
            expect(filter).toBe("openFemaDataSet eq 'MissionAssignments' and datasetVersion eq 3");
            return fieldsResponse([{ name: 'maId' }, { name: 'disasterNumber' }]);
          },
        ],
      ]),
    );
    const error = await rejection(
      svc.fetchDataset('MissionAssignments', { select: 'bogusField', top: 1 }, queryCtx()),
    );
    expect(error.data?.availableFields).toEqual(['disasterNumber', 'maId']);
    expect(fieldLookupUrls()).toHaveLength(1);
  });

  it.each([
    ['OpenFemaDataSets', 'DataSets', [{ name: 'identifier' }, { name: 'name' }]],
    ['DataSets', 'DataSets', [{ name: 'identifier' }, { name: 'name' }]],
    ['OpenFemaDataSetFields', 'DataSetFields', [{ name: 'datasetId' }, { name: 'name' }]],
    ['DataSetFields', 'DataSetFields', [{ name: 'datasetId' }, { name: 'name' }]],
  ] as const)(
    'maps %s to catalog name %s in OpenFemaDataSetFields without recursion',
    async (dataset, expectedCatalogName, rows) => {
      fetchMock.mockImplementation(
        routeFetch([
          [
            `${endpoint(dataset, 1)}%24inlinecount=allpages&%24select=bogusField`,
            () => jsonResponse(400, ERROR_BODIES.selectUnknownField),
          ],
          [
            `${FIELDS_URL}%24inlinecount=allpages&%24filter=openFemaDataSet`,
            (url) => {
              expect(new URL(url).searchParams.get('$filter')).toBe(
                `openFemaDataSet eq '${expectedCatalogName}' and datasetVersion eq 1`,
              );
              return fieldsResponse(rows);
            },
          ],
          [CATALOG_URL, () => catalogResponse()],
        ]),
      );
      const error = await rejection(
        svc.fetchDataset(dataset, { select: 'bogusField', top: 1 }, queryCtx()),
      );
      expect(error.data?.availableFields).toEqual(rows.map((r) => r.name).sort());
      // Exactly 1 catalog read + 1 failing query + 1 field lookup.
      expect(calledUrls(fetchMock)).toHaveLength(3);
    },
  );

  it('does not recurse when querying OpenFemaDataSetFields fails with an unknown-field 400', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [FIELDS_URL, () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
      ]),
    );
    const error = await rejection(
      svc.fetchDataset('OpenFemaDataSetFields', { select: 'bogusField', top: 1 }, queryCtx()),
    );
    expect(error.data).toMatchObject({
      reason: 'invalid_select',
      recovery: { hint: contractRecovery('invalid_select') },
    });
    expect(error.data).not.toHaveProperty('availableFields');
    // 1 catalog + 1 failing query + 1 failed lookup (no recursion, no retry).
    expect(calledUrls(fetchMock)).toHaveLength(3);
  });

  it('escapes single quotes in catalog names when querying OpenFemaDataSetFields', async () => {
    const rows = [
      ...CATALOG_ROWS,
      {
        name: "Fema'sSpecial",
        version: 1,
        webService: 'https://www.fema.gov/api/open/v1/FemasSpecial',
      },
    ];
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse(rows)],
        [endpoint('FemasSpecial', 1), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
        [
          FIELDS_URL,
          (url) => {
            expect(new URL(url).searchParams.get('$filter')).toBe(
              "openFemaDataSet eq 'Fema''sSpecial' and datasetVersion eq 1",
            );
            return fieldsResponse([{ name: 'id' }]);
          },
        ],
      ]),
    );
    const error = await rejection(
      svc.fetchDataset('FemasSpecial', { select: 'bogusField', top: 1 }, queryCtx()),
    );
    expect(error.data?.availableFields).toEqual(['id']);
  });

  it.each([
    ['HTTP 404', () => htmlResponse(404)],
    ['HTTP 429', () => new Response('rate limited', { status: 429 })],
    ['HTTP 500', () => new Response('server error', { status: 500 })],
    ['network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['malformed JSON', () => new Response('{not json', { status: 200 })],
    ['empty body', () => new Response('', { status: 200 })],
    ['missing rows array', () => jsonResponse(200, { metadata: { count: 0 } })],
    ['0 rows', () => fieldsResponse([])],
    [
      'only blank/non-string rows',
      () => fieldsResponse([{ name: '' }, { name: '  ' }, { name: null }]),
    ],
  ] as const)(
    'degrades cleanly on %s without retrying and does not cache the failure',
    async (_label, failLookup) => {
      let lookupCalls = 0;
      fetchMock.mockImplementation(
        routeFetch([
          [CATALOG_URL, () => catalogResponse()],
          [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
          [
            FIELDS_URL,
            () => {
              lookupCalls++;
              return lookupCalls === 1 ? failLookup() : fieldsResponse(DDS_FIELDS_RAW);
            },
          ],
        ]),
      );

      const degraded = await rejection(
        svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx()),
      );
      expect(degraded.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(degraded.message).toBe(
        `Invalid select: field "bogusField" does not exist in ${DDS}. Field names are case-sensitive.`,
      );
      expect(degraded.data).toEqual({
        reason: 'invalid_select',
        code: 'OF_OQP_003',
        recovery: { hint: contractRecovery('invalid_select') },
      });
      expect(lookupCalls).toBe(1);

      // Next call retries the lookup (not cached as empty) and succeeds.
      const recovered = await rejection(
        svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx()),
      );
      expect(recovered.data?.availableFields).toEqual(DDS_FIELDS_SORTED);
      expect(lookupCalls).toBe(2);
    },
  );

  it('bounds a stalled field-lookup body at 2,000 ms, stops its I/O, and degrades cleanly', async () => {
    vi.useFakeTimers();
    let stopped = false;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
        [
          FIELDS_URL,
          (_url, options) =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{'));
                  options?.signal?.addEventListener(
                    'abort',
                    () => {
                      stopped = true;
                      controller.error(options.signal?.reason);
                    },
                    { once: true },
                  );
                },
              }),
            ),
        ],
      ]),
    );

    let settled = false;
    const pending = rejection(
      svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx()),
    ).then((err) => {
      settled = true;
      return err;
    });
    await vi.advanceTimersByTimeAsync(1999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;
    expect(settled).toBe(true);
    expect(stopped).toBe(true);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data).not.toHaveProperty('availableFields');
    expect(fieldLookupUrls()).toHaveLength(1);
  });

  it('bounds the field lookup by a remaining deadline shorter than 2,000 ms', async () => {
    vi.useFakeTimers();
    let stopped = false;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint(DDS, 2),
          () =>
            new Promise((resolve) => {
              setTimeout(() => resolve(jsonResponse(400, ERROR_BODIES.selectUnknownField)), 600);
            }),
        ],
        [
          FIELDS_URL,
          (_url, options) =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener(
                'abort',
                () => {
                  stopped = true;
                  reject(options.signal?.reason);
                },
                { once: true },
              );
            }),
        ],
      ]),
    );

    let settled = false;
    const pending = rejection(
      svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx(), { deadlineMs: 1000 }),
    ).then((err) => {
      settled = true;
      return err;
    });
    // 600 ms for the 400 + 399 ms into the 400 ms remaining lookup budget = still pending.
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;
    expect(settled).toBe(true);
    expect(stopped).toBe(true);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data).not.toHaveProperty('availableFields');
    expect(fieldLookupUrls()).toHaveLength(1);
  });

  it('skips the field lookup with zero requests when remaining deadline is <= 1 ms', async () => {
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      fetchMock
        .mockImplementationOnce(async () => catalogResponse())
        .mockImplementationOnce(async () => {
          now.mockReturnValue(start + 999);
          return jsonResponse(400, ERROR_BODIES.selectUnknownField);
        });
      const error = await rejection(
        svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx(), { deadlineMs: 1000 }),
      );
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data).not.toHaveProperty('availableFields');
      expect(fieldLookupUrls()).toHaveLength(0);
      expect(calledUrls(fetchMock)).toHaveLength(2);
    } finally {
      now.mockRestore();
    }
  });

  it('skips the field lookup and rejects as cancelled when ctx.signal aborts before lookup starts', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint(DDS, 2),
          () => {
            controller.abort();
            return jsonResponse(400, ERROR_BODIES.selectUnknownField);
          },
        ],
      ]),
    );

    const ctx = createMockContext({
      errors: femaQueryDataset.errors,
      signal: controller.signal,
    });
    const error = await rejection(svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, ctx));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(fieldLookupUrls()).toHaveLength(0);
  });

  it('rethrows caller cancellation during field lookup instead of degrading', async () => {
    const controller = new AbortController();
    let stopped = false;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
        [
          FIELDS_URL,
          (_url, options) =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener(
                'abort',
                () => {
                  stopped = true;
                  reject(options.signal?.reason);
                },
                { once: true },
              );
            }),
        ],
      ]),
    );

    const ctx = createMockContext({
      errors: femaQueryDataset.errors,
      signal: controller.signal,
    });
    const pending = rejection(svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, ctx));
    // Wait until the field lookup request is in flight.
    await vi.waitFor(() => expect(fieldLookupUrls()).toHaveLength(1));
    controller.abort(new DOMException('cancelled', 'TimeoutError'));
    const error = await pending;
    expect(stopped).toBe(true);
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });

  it('does not abort a sibling caller field lookup when one caller cancels', async () => {
    const secondLookup = Promise.withResolvers<Response>();
    let lookupIndex = 0;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
        [
          FIELDS_URL,
          (_url, options) => {
            lookupIndex++;
            if (lookupIndex === 1) {
              return new Promise((_resolve, reject) => {
                options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
                  once: true,
                });
              });
            }
            return secondLookup.promise;
          },
        ],
      ]),
    );

    const callerA = new AbortController();
    const ctxA = createMockContext({ errors: femaQueryDataset.errors, signal: callerA.signal });
    const ctxB = createMockContext({ errors: femaQueryDataset.errors });

    const reqA = rejection(svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, ctxA));
    const reqB = rejection(svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, ctxB));
    await vi.waitFor(() => expect(fieldLookupUrls()).toHaveLength(2));

    callerA.abort();
    expect((await reqA).code).toBe(JsonRpcErrorCode.RequestCancelled);

    secondLookup.resolve(fieldsResponse(DDS_FIELDS_RAW));
    const errB = await reqB;
    expect(errB.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(errB.data?.availableFields).toEqual(DDS_FIELDS_SORTED);
  });

  it('clears cached field lists when the 6-hour catalog TTL refreshes', async () => {
    vi.useFakeTimers();
    let generation = 1;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
        [
          FIELDS_URL,
          () =>
            fieldsResponse(
              generation === 1 ? [{ name: 'state' }] : [{ name: 'state' }, { name: 'newField' }],
            ),
        ],
      ]),
    );

    const first = await rejection(
      svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx()),
    );
    expect(first.data?.availableFields).toEqual(['state']);
    expect(fieldLookupUrls()).toHaveLength(1);

    // Past the 6-hour catalog TTL: catalog refreshes and clears the field cache.
    generation = 2;
    vi.advanceTimersByTime(6 * 60 * 60 * 1000 + 1);
    const second = await rejection(
      svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx()),
    );
    expect(second.data?.availableFields).toEqual(['newField', 'state']);
    expect(fieldLookupUrls()).toHaveLength(2);
  });

  it('preserves cached field lists when a catalog refresh fails and falls back to the previous catalog', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
        [FIELDS_URL, () => fieldsResponse(DDS_FIELDS_RAW)],
      ]),
    );
    const first = await rejection(
      svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx()),
    );
    expect(first.data?.availableFields).toEqual(DDS_FIELDS_SORTED);
    expect(fieldLookupUrls()).toHaveLength(1);

    vi.advanceTimersByTime(6 * 60 * 60 * 1000 + 1);
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => new Response('down', { status: 503 })],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
      ]),
    );
    const second = await rejection(
      svc.fetchDataset(DDS, { select: 'bogusField', top: 1 }, queryCtx()),
    );
    expect(second.data?.availableFields).toEqual(DDS_FIELDS_SORTED);
    expect(fieldLookupUrls()).toHaveLength(1);
  });
});
