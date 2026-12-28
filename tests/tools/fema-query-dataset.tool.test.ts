/**
 * @fileoverview Tests for fema_query_dataset — the generic escape hatch — run through the
 * tool contract (schema → handler → format → error envelope) against the real
 * OpenFemaService, with `fetch` stubbed by bodies captured from the live OpenFEMA API.
 * @module tests/tools/fema-query-dataset.tool.test
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { CanvasRegistry, DataCanvas, DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { femaQueryDataset } from '@/mcp-server/tools/definitions/fema-query-dataset.tool.js';
import { setCanvas } from '@/services/canvas/canvas-accessor.js';
import { initOpenFemaService } from '@/services/openfema/openfema-service.js';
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
import { jsonFallback, renderedText } from '../helpers/rendered-markdown.js';

// Skip only the deliberate 500ms inter-page pacing in the large-match fixtures.
vi.mock(import('node:timers/promises'), async (original) => ({
  ...(await original()),
  setTimeout: vi.fn().mockResolvedValue(undefined),
}));

const DDS = 'DisasterDeclarationsSummaries';
const DDS_ROW = {
  disasterNumber: 4781,
  state: 'TX',
  declarationDate: '2024-09-27T00:00:00.000Z',
};

type ErrorEnvelope = {
  code: number;
  message: string;
  data: { reason?: string; code?: string; name?: string; recovery?: { hint: string } };
};

function recovery(reason: string): string {
  const entry = femaQueryDataset.errors?.find((e) => e.reason === reason);
  if (!entry) throw new Error(`test setup: no contract entry for reason "${reason}"`);
  return entry.recovery;
}

function contentText(result: { content: unknown[] }): string {
  return (result.content as Array<{ type: string; text?: string }>)
    .map((block) => block.text ?? '')
    .join('\n');
}

function errorOf(result: { structuredContent?: unknown }): ErrorEnvelope {
  return (result.structuredContent as { error: ErrorEnvelope }).error;
}

let fetchMock: Mock;

beforeEach(() => {
  fetchMock = vi.fn().mockRejectedValue(new Error('unmocked fetch'));
  vi.stubGlobal('fetch', fetchMock);
  initOpenFemaService({} as unknown as AppConfig, {} as unknown as StorageService);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fema_query_dataset — success', () => {
  it('returns rows on both client surfaces for a v2 dataset', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [DDS_ROW], 1)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      filter: "state eq 'TX'",
      limit: 10,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      dataset: DDS,
      rows: [DDS_ROW],
      total_count: 1,
      returned_count: 1,
    });
    const text = contentText(result);
    expect(text).toContain(`1 of 1 records`);
    expect(text).toContain('4781');
    expect(text).toContain('declarationDate');
    expect(result.structuredContent).not.toHaveProperty('notice');
  });

  it.each([
    ['FemaWebDeclarationAreas', 1],
    ['NfipClaims', 3],
    ['HazardMitigationGrantProgramDisasterSummaries', 3],
  ])('queries %s at v%i from the catalog', async (dataset, version) => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint(dataset, version),
          () => envelopeResponse(dataset, [{ id: 7 }], 1, `v${version}`),
        ],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset, limit: 1 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ dataset, rows: [{ id: 7 }] });
    expect(calledUrls(fetchMock)[1]?.startsWith(endpoint(dataset, version))).toBe(true);
  });

  it.each([
    ['OpenFemaDataSets', 'name'],
    ['DataSets', 'name'],
    ['DataSetFields', 'name'],
    ['OpenFemaDataSetFields', 'name'],
  ])(
    'returns rows for the metadata dataset %s at v1 on both surfaces (#33)',
    async (dataset, field) => {
      fetchMock.mockImplementation(
        routeFetch([
          // Ahead of the catalog route: the data request's query starts with $top, the catalog read's with $select.
          [
            `${endpoint(dataset, 1)}%24inlinecount=allpages&%24top=`,
            () => envelopeResponse(dataset, [{ [field]: 'NfipClaims' }], 78, 'v1'),
          ],
          [CATALOG_URL, () => catalogResponse()],
        ]),
      );
      const result = await runToolContract(femaQueryDataset, { dataset, limit: 1 });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        dataset,
        rows: [{ name: 'NfipClaims' }],
        total_count: 78,
        returned_count: 1,
      });
      const text = contentText(result);
      expect(text).toContain(`1 of 78 records`);
      expect(text).toContain('NfipClaims');
      expect(calledUrls(fetchMock)[1]?.startsWith(endpoint(dataset, 1))).toBe(true);
    },
  );

  it('empty result: no rows on either surface, with an explanatory notice', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [], 0)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      filter: "state eq 'ZZ'",
    });
    expect(result.isError).not.toBe(true);
    const notice = `No records found in dataset "${DDS}" with the given filters. Check field names and filter syntax.`;
    expect(result.structuredContent).toMatchObject({
      rows: [],
      total_count: 0,
      returned_count: 0,
      notice,
    });
    const text = contentText(result);
    expect(text).toContain('No records returned');
    expect(text).toContain(notice);
  });

  it('cap reached: returned_count equals the limit and the total discloses the rest', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ ...DDS_ROW, disasterNumber: 4700 + i }));
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, rows, 195)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 3 });
    expect(result.structuredContent).toMatchObject({
      total_count: 195,
      returned_count: 3,
      totalCount: 195,
      next_offset: 3,
      notice:
        'Returned 3 of the 195 matching records from offset 0, as many as limit allows; continue with offset 3.',
    });
    expect(contentText(result)).toContain('3 of 195 records');
    expect(calledUrls(fetchMock)[1]).toContain('%24top=3&%24skip=0');
  });

  it('offset past the end: empty page with the full total', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [], 195)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, offset: 5000 });
    expect(result.isError).not.toBe(true);
    const notice =
      'Offset 5000 is past the end of the 195 matching records; the last valid offset is 194.';
    expect(result.structuredContent).toMatchObject({
      rows: [],
      total_count: 195,
      returned_count: 0,
      totalCount: 195,
      notice,
    });
    const text = contentText(result);
    expect(text).toContain('0 of 195 records');
    expect(text).toContain(notice);
    expect(text).not.toMatch(/\bno\b[^.\n]*\brecords\b/i);
    expect(calledUrls(fetchMock)[1]).toContain('%24skip=5000');
  });

  it('offset exactly at the total is past the end', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, [], 195)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, offset: 195 });
    expect((result.structuredContent as { notice: string }).notice).toContain(
      'last valid offset is 194',
    );
  });

  it('invalid input is rejected before any request', async () => {
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 0 });
    expect(result.isError).toBe(true);
    expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('fema_query_dataset — error contract on the wire', () => {
  function reject400(body: unknown) {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => jsonResponse(400, body)],
      ]),
    );
  }

  /** The #4 / #2 / #15 invariants on both surfaces. */
  function expectSanitized(result: Awaited<ReturnType<typeof runToolContract>>, reason: string) {
    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data.reason).toBe(reason);
    expect(error.data.recovery?.hint).toBe(recovery(reason));
    expect(error.data).not.toHaveProperty('name');
    const text = contentText(result);
    for (const surface of [error.message, text]) {
      expect(surface).not.toMatch(/at \d+/);
      expect(surface).not.toContain('[undefined]');
      expect(surface).not.toMatch(/Int32|Int16|SByte|Byte\b/);
    }
    expect(text).toContain(recovery(reason));
    expect(text).toContain(`reason ${reason}`);
    return { error, text };
  }

  it('unknown select field → invalid_select', async () => {
    reject400(ERROR_BODIES.selectUnknownField);
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      select: 'disasterNumber,bogusField',
      limit: 1,
    });
    const { error } = expectSanitized(result, 'invalid_select');
    expect(error.data.code).toBe('OF_OQP_003');
    expect(error.message).toContain('select');
    expect(error.message).toContain('bogusField');
    expect(error.message).not.toContain('$filter');
  });

  it('unknown orderby field → invalid_orderby', async () => {
    reject400(ERROR_BODIES.orderbyUnknownField);
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      orderby: 'bogusField desc',
      limit: 1,
    });
    const { error } = expectSanitized(result, 'invalid_orderby');
    expect(error.data.code).toBe('OF_OQP_001');
    expect(error.message).toContain('orderby');
    expect(error.message).toContain('bogusField');
  });

  it('unquoted string in a filter → invalid_filter naming the value read as a field', async () => {
    reject400(ERROR_BODIES.filterUnquotedString);
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, filter: 'state eq TX' });
    const { error } = expectSanitized(result, 'invalid_filter');
    expect(error.data.code).toBe('OF_OQP_002');
    expect(error.message).toContain('"TX"');
    expect(recovery('invalid_filter')).toContain("state eq 'TX'");
  });

  it('fyDeclared overflow → names fyDeclared, never the disaster number', async () => {
    reject400(ERROR_BODIES.filterFyDeclaredOverflow);
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      filter: 'fyDeclared eq 40000',
    });
    const { error, text } = expectSanitized(result, 'invalid_filter');
    expect(error.message).toContain('fyDeclared');
    expect(text).not.toMatch(/disaster number/i);
  });

  it('disasterNumber overflow keeps the FEMA range sentence', async () => {
    reject400(ERROR_BODIES.filterDisasterNumberOverflow);
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      filter: 'disasterNumber eq 32768',
    });
    const { error } = expectSanitized(result, 'invalid_filter');
    expect(error.message).toBe('Disaster number is outside the valid FEMA range (1–32767).');
  });

  it('untyped parser error with one expression → that expression’s reason, no upstream code', async () => {
    reject400(ERROR_BODIES.untypedUnexpectedCharacter);
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      filter: 'INVALID FILTER EXPRESSION',
    });
    const { error } = expectSanitized(result, 'invalid_filter');
    expect(error.data).not.toHaveProperty('code');
    expect(error.message).toContain('filter');
  });

  it('untyped parser error with several expressions → invalid_odata_syntax naming each', async () => {
    reject400(ERROR_BODIES.untypedFailAtZero);
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      filter: 'INVALID FILTER EXPRESSION',
      select: 'disasterNumber,,',
    });
    const { error } = expectSanitized(result, 'invalid_odata_syntax');
    expect(error.data).not.toHaveProperty('code');
    expect(error.message).toContain('filter');
    expect(error.message).toContain('select');
  });

  it('a name missing from the catalog → unknown_dataset without a data request (regression #10)', async () => {
    fetchMock.mockImplementation(routeFetch([[CATALOG_URL, () => catalogResponse()]]));
    const result = await runToolContract(femaQueryDataset, { dataset: 'NotARealDataset123' });
    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data).toMatchObject({
      reason: 'unknown_dataset',
      recovery: { hint: recovery('unknown_dataset') },
    });
    const text = contentText(result);
    expect(text).toContain('NotARealDataset123');
    expect(text).not.toContain('HTML');
    expect(text).not.toContain('instead of JSON');
    expect(text).not.toMatch(/\bv2\b/);
    expect(calledUrls(fetchMock)).toHaveLength(1);
  });

  it('a case-only mismatch → unknown_dataset suggesting the catalog spelling, with no data request', async () => {
    fetchMock.mockImplementation(routeFetch([[CATALOG_URL, () => catalogResponse()]]));
    const result = await runToolContract(femaQueryDataset, { dataset: 'nfipClaims' });
    const error = errorOf(result);
    expect(error.data).toMatchObject({
      reason: 'unknown_dataset',
      recovery: { hint: recovery('unknown_dataset') },
    });
    expect(error.message).toContain('Did you mean "NfipClaims"?');
    expect(contentText(result)).toContain('Did you mean "NfipClaims"?');
    expect(calledUrls(fetchMock)).toHaveLength(1);
  });

  it('an HTML 404 from a catalog-listed dataset → dataset_not_served on both surfaces (#33)', async () => {
    const dataset = 'PublicAssistanceProjectsStatus';
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(dataset, 1), () => htmlResponse(404)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset, limit: 1 });
    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data).toMatchObject({
      reason: 'dataset_not_served',
      recovery: { hint: recovery('dataset_not_served') },
    });
    const text = contentText(result);
    expect(text).toContain(dataset);
    expect(text).toContain(recovery('dataset_not_served'));
    expect(text).toContain('reason dataset_not_served');
    for (const surface of [error.message, text]) {
      expect(surface).not.toMatch(/spell|case-sensitive|Did you mean|HTML/i);
    }
  });

  it('declares dataset_not_served and narrows unknown_dataset to names missing from the catalog', () => {
    const entry = (reason: string) => femaQueryDataset.errors?.find((e) => e.reason === reason);
    expect(entry('dataset_not_served')).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      thrownBy: 'service',
    });
    expect(entry('dataset_not_served')).not.toHaveProperty('retryable');
    expect(entry('unknown_dataset')?.when).not.toMatch(/endpoint/i);
  });

  /** The issue's reproductions: 45 long substringof clauses (~15,000 characters), 100 or-joined comparisons. */
  const longFilter = Array.from(
    { length: 45 },
    () => `substringof('${'a'.repeat(300)}',designatedArea)`,
  ).join(' or ');
  const deepFilter = Array.from({ length: 100 }, (_, i) => `disasterNumber eq ${4000 + i}`).join(
    ' or ',
  );

  it('an over-long filter → request_too_long on both surfaces, never dataset_not_served (#48)', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => cdnBadRequestResponse()],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, filter: longFilter });
    const { error, text } = expectSanitized(result, 'request_too_long');
    expect(error.message).toMatch(
      /^OpenFEMA refused the request: its URL is [\d,]+ characters long/,
    );
    expect(text).toContain('8,900 characters');
    expect(text).toContain("in ('a','b')");
    for (const surface of [error.message, text]) {
      expect(surface).not.toMatch(/not serve|not found|catalog|Bad Request/i);
    }
  });

  it('an over-nested filter → filter_too_complex on both surfaces, not a quoting hint (#48)', async () => {
    reject400(ERROR_BODIES.filterTooDeep);
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, filter: deepFilter });
    const { error, text } = expectSanitized(result, 'filter_too_complex');
    expect(error.data.code).toBe('OF_OQP_000');
    expect(text).toContain('100 levels deep');
    expect(text).toContain("in ('a','b','c')");
    for (const surface of [error.message, text]) {
      expect(surface).not.toMatch(/could not parse|single quotes|Query too complex/i);
    }
  });

  it('declares request_too_long and filter_too_complex as service-thrown input errors (#48)', () => {
    for (const reason of ['request_too_long', 'filter_too_complex']) {
      expect(femaQueryDataset.errors?.find((e) => e.reason === reason)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
      });
    }
  });

  it('an unreadable catalog with nothing cached → catalog_unavailable', async () => {
    fetchMock.mockImplementation(
      routeFetch([[CATALOG_URL, () => new Response('down', { status: 503 })]]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS });
    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({
      reason: 'catalog_unavailable',
      recovery: { hint: recovery('catalog_unavailable') },
    });
    expect(contentText(result)).toContain(recovery('catalog_unavailable'));
  });
});

/** Markdown table lines of a `content[]` text: every line that opens with a cell boundary. */
function tableLines(text: string): string[] {
  return text.split('\n').filter((line) => line.startsWith('| '));
}

/** Cells of one table line, split on unescaped pipes. */
function cellsOf(line: string): string[] {
  return line.split(/(?<!\\)\|/).slice(1, -1);
}

describe('fema_query_dataset — format', () => {
  it('renders a page of scalar records as one header, one separator, and one line per record', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint(DDS, 2),
          () => envelopeResponse(DDS, [DDS_ROW, { ...DDS_ROW, disasterNumber: 4782 }], 2),
        ],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 2 });
    expect(tableLines(contentText(result))).toEqual([
      '| disasterNumber | state | declarationDate |',
      '| --- | --- | --- |',
      '| 4781 | TX | 2024-09-27T00:00:00.000Z |',
      '| 4782 | TX | 2024-09-27T00:00:00.000Z |',
    ]);
  });

  it('preserves complete nested values and multiline text with JSON fallback (#43, #67)', async () => {
    const row = {
      name: 'NfipClaims',
      distribution: [
        { format: 'csv', accessURL: 'https://example.test/claims.csv' },
        { format: 'parquet', accessURL: 'https://example.test/claims.parquet' },
      ],
      keyword: ['NFIP', 'claims', 'flood insurance'],
      license: null,
      title: '',
      description: 'Paragraph one.\r\n\r\nPara | two.\nThree.\rFour',
      version: 3,
      api: true,
    };
    fetchMock.mockImplementation(
      routeFetch([
        // Ahead of the catalog route: only the data request carries this $filter.
        [
          `${endpoint('OpenFemaDataSets', 1)}%24inlinecount=allpages&%24filter=`,
          () => envelopeResponse('OpenFemaDataSets', [row], 1, 'v1'),
        ],
        [CATALOG_URL, () => catalogResponse()],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: 'OpenFemaDataSets',
      filter: "name eq 'NfipClaims'",
      limit: 1,
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify((result.structuredContent as { rows: unknown[] }).rows)).toBe(
      JSON.stringify([row]),
    );
    expect(jsonFallback((result.content![0] as { text: string }).text)).toEqual({
      dataset: 'OpenFemaDataSets',
      rows: [row],
      total_count: 1,
      returned_count: 1,
    });
    expect(contentText(result)).not.toContain('[object Object]');
  });

  it('renders a page of more than 50 records as the same table, with every selected field (#43, regression #18)', async () => {
    const rows = Array.from({ length: 51 }, (_, i) => ({
      identifier: `urn:oid:2.49.0.1.840.0.${i}`,
      code: ['IPAWSv1.0'],
      note: null,
      info: [{ category: ['Met'], event: 'Flood Warning', ihProgramDeclared: false }],
      paProgramDeclared: true,
    }));
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [endpoint(DDS, 2), () => envelopeResponse(DDS, rows, 51)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 51 });
    expect(JSON.stringify((result.structuredContent as { rows: unknown[] }).rows)).toBe(
      JSON.stringify(rows),
    );
    const text = contentText(result);
    const lines = tableLines(text);
    expect(lines).toHaveLength(53);
    expect(lines[0]).toBe('| identifier | code | note | info | paProgramDeclared |');
    expect(renderedText((result.content![0] as { text: string }).text).slice(6)).toEqual(
      rows.flatMap((r) => [
        r.identifier,
        '["IPAWSv1.0"]',
        'null',
        '[{"category":["Met"],"event":"Flood Warning","ihProgramDeclared":false}]',
        'true',
      ]),
    );
    for (const line of lines) expect(cellsOf(line)).toHaveLength(5);
    expect(text).not.toContain('[object Object]');
    expect(text).not.toContain('note: null');
  });

  it('preserves multiline field names through complete JSON fallback (#43, #67)', () => {
    const blocks = femaQueryDataset.format!({
      dataset: DDS,
      rows: [{ 'a|b': 1, 'c\nd': 2 }],
      total_count: 1,
      returned_count: 1,
    });
    expect(jsonFallback((blocks[0] as { text: string }).text)).toEqual({
      dataset: DDS,
      rows: [{ 'a|b': 1, 'c\nd': 2 }],
      total_count: 1,
      returned_count: 1,
    });
  });
});

describe('fema_query_dataset — DataCanvas (#72)', () => {
  let canvas: DataCanvas;
  const ctx = createMockContext();
  const preview = { dataset: DDS, limit: 1 };
  const query = { ...preview, stage: true };

  beforeEach(() => {
    const provider = new DuckdbProvider({
      defaultRowLimit: 100,
      exportRootPath: './.canvas-exports',
      memoryLimitMb: 64,
      schemaSniffRows: 10,
    });
    canvas = new DataCanvas(provider, new CanvasRegistry(provider));
    setCanvas(canvas);
  });
  afterEach(async () => {
    setCanvas(undefined);
    await canvas.shutdown(ctx);
  });

  it.each([{}, { stage: false }])(
    'an existing canvas ID still requests staging (%j)',
    async (options) => {
      const instance = await canvas.acquire(undefined, ctx);
      serveMatch(3, (id) => ({ id }));
      const result = await runToolContract(femaQueryDataset, {
        ...preview,
        ...options,
        canvas_id: instance.canvasId,
      });
      expect(result.structuredContent).toMatchObject({
        rows: [{ id: 0 }],
        next_offset: 1,
        canvas_id: instance.canvasId,
        canvas_tables: [{ dataset: DDS, staged_count: 3, truncated: false }],
      });
      expect(renderedText(contentText(result)).join('\n')).toContain(instance.canvasId);
      expect(contentText(result)).toContain('**Staged rows:** 3');
      expect(contentText(result)).not.toContain('stage: true');
      expect(await instance.describe()).toHaveLength(1);
    },
  );

  it.each([{}, { stage: false }])(
    'skips the drain and offers SQL for a preview (%j)',
    async (options) => {
      serveMatch(60_000, (id) => ({ id }));
      const result = await runToolContract(femaQueryDataset, { ...preview, ...options });
      expect(result.structuredContent).toMatchObject({
        rows: [{ id: 0 }],
        total_count: 60_000,
        returned_count: 1,
        next_offset: 1,
      });
      expect(result.structuredContent).not.toHaveProperty('canvas_id');
      expect(result.structuredContent).not.toHaveProperty('canvas_tables');
      for (const surface of [page(result).notice, contentText(result)]) {
        expect(surface).toContain('stage: true');
        expect(surface).toContain('50,000');
        expect(surface).toContain('continue with offset 1');
      }
      expect(contentText(result)).not.toContain('**Canvas ID:**');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(canvas.countForTenant(ctx)).toBe(0);
    },
  );

  it('offers staging on character overflow alongside the deprecation notice', async () => {
    fetchMock.mockResolvedValueOnce(catalogResponse()).mockResolvedValueOnce(
      jsonResponse(200, {
        metadata: {
          count: 20,
          entityname: DDS,
          version: 'v2',
          DeprecationInformation: {
            depDate: '2099-01-01T00:00:00.000Z',
            depApiMessage: 'Data is frozen.',
          },
        },
        [DDS]: Array.from({ length: 20 }, (_, i) => wideRow(i, 10000)),
      }),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS });
    expect(result.structuredContent).toMatchObject({ next_offset: 9, returned_count: 9 });
    for (const surface of [page(result).notice, contentText(result)]) {
      expect(surface).toContain('Data is frozen.');
      expect(surface).toContain('stage: true');
    }
    expect(canvas.countForTenant(ctx)).toBe(0);
  });

  it('rejects an invalid staging option before reaching OpenFEMA', async () => {
    const result = await runToolContract<AnyToolDefinition>(femaQueryDataset, {
      ...preview,
      stage: 'sometimes',
    });
    expect(errorOf(result).data.reason).toBe('invalid_arguments');
    expect(contentText(result)).toContain('stage');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not offer unavailable SQL on an inline-only deployment', async () => {
    setCanvas(undefined);
    serveMatch(3);
    for (const args of [preview, query]) {
      const result = await runToolContract(femaQueryDataset, args);
      expect(result.structuredContent).toMatchObject({ next_offset: 1 });
      expect(result.structuredContent).not.toHaveProperty('canvas_id');
      expect(contentText(result)).not.toContain('stage: true');
    }
  });

  it('keeps fitting, later, empty and past-end pages inline without extra reads', async () => {
    for (const [count, offset] of [
      [1, 0],
      [3, 1],
      [0, 0],
      [3, 3],
    ] as const) {
      serveMatch(count);
      for (const args of [preview, query, { ...preview, canvas_id: 'Ab_012-xy9' }]) {
        const result = await runToolContract(femaQueryDataset, { ...args, offset });
        expect(result.structuredContent).toMatchObject({
          total_count: count,
          returned_count: offset < count ? 1 : 0,
        });
        expect(result.structuredContent).not.toHaveProperty('canvas_id');
        expect(contentText(result)).not.toContain('stage: true');
      }
    }
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(endpoint(DDS, 2)))).toHaveLength(12);
  });

  it.each([50_000, 50_001])(
    'breaks ties without exposing the extra id or merging projections (%i rows)',
    async (count) => {
      serveMatch(count, (i) => ({ state: 'TX', id: i }));
      const result = await runToolContract(femaQueryDataset, {
        ...query,
        filter: "state eq 'TX'",
        select: 'state',
        orderby: 'state desc',
      });
      expect(result.structuredContent).toMatchObject({
        next_offset: 1,
        canvas_tables: [{ staged_count: 50_000, truncated: count > 50_000 }],
      });
      const {
        canvas_id,
        canvas_tables: [{ table_name }],
      } = result.structuredContent as {
        canvas_id: string;
        canvas_tables: [{ table_name: string }];
      };
      const instance = await canvas.acquire(canvas_id, ctx);
      expect((await instance.query(`SELECT * FROM ${table_name} LIMIT 2`)).rows).toEqual([
        { state: 'TX' },
        { state: 'TX' },
      ]);
      const urls = calledUrls(fetchMock)
        .filter((url) => url.startsWith(endpoint(DDS, 2)))
        .map((url) => new URL(url).searchParams);
      expect(urls[0]?.get('$orderby')).toBe('state desc');
      expect(urls.slice(1).map((params) => Number(params.get('$skip')))).toEqual([
        0, 5000, 10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000,
      ]);
      for (const params of urls.slice(1)) {
        expect(params.get('$select')).toBe('state,id');
        expect(params.get('$orderby')).toBe('state desc,id');
        expect(params.get('$filter')).toBe("state eq 'TX'");
      }
      expect(contentText(result)).toContain(`**Truncated:** ${count > 50_000}`);
    },
  );

  it.each([
    'missing key',
    'duplicate key',
    'count change',
    'short page',
    'missing count',
    'missing rows',
    'malformed record',
  ])('retains existing tables and the page after a %s', async (defect) => {
    const instance = await canvas.acquire(undefined, ctx);
    await instance.registerTable('existing', [{ n: 1 }]);
    const count = 10001;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint(DDS, 2),
          (url) => {
            const skip = queryParam(url, 'skip') ?? 0;
            const top = queryParam(url, 'top') ?? 1;
            if (skip < 10000)
              return envelopeResponse(
                DDS,
                Array.from({ length: top }, (_, i) => ({ id: skip + i })),
                count,
              );
            if (defect === 'missing count') return jsonResponse(200, { [DDS]: [{ id: 10000 }] });
            if (defect === 'missing rows') return jsonResponse(200, { metadata: { count } });
            const row =
              defect === 'missing key'
                ? {}
                : defect === 'malformed record'
                  ? null
                  : { id: defect === 'duplicate key' ? 0 : 10000 };
            return envelopeResponse(
              DDS,
              defect === 'short page' ? [] : [row],
              defect === 'count change' ? count + 1 : count,
            );
          },
        ],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      ...query,
      canvas_id: instance.canvasId,
    });
    expect(result.structuredContent).toMatchObject({
      next_offset: 1,
      rows: [{ id: 0 }],
      notice: expect.stringContaining('Canvas staging was unavailable'),
    });
    expect(result.structuredContent).not.toHaveProperty('canvas_tables');
    expect(contentText(result)).toContain('Canvas staging was unavailable');
    expect((await instance.describe()).map((table) => table.name)).toEqual(['existing']);
  });

  it('stages a budget-cut match even when limit exceeds the count', async () => {
    serveMatch(20, (i) => wideRow(i, 10000));
    const result = await runToolContract(femaQueryDataset, { ...query, limit: 100 });
    expect(result.structuredContent).toMatchObject({
      returned_count: 9,
      next_offset: 9,
      canvas_tables: [{ staged_count: 20 }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { count: 1, rows: [] },
    { count: 0, rows: [{ id: 1 }] },
    { count: -1, rows: [{ id: 1 }] },
  ])('does not invent a page for inconsistent metadata ($count)', async ({ count, rows }) => {
    fetchMock
      .mockResolvedValueOnce(catalogResponse())
      .mockResolvedValueOnce(envelopeResponse(DDS, rows, count));
    const result = await runToolContract(femaQueryDataset, query);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable },
    });
    expect(contentText(result)).not.toContain('past the end');
    expect(canvas.countForTenant(ctx)).toBe(0);
  });

  it('stops waiting for a shared catalog on cancellation and preserves the other caller', async () => {
    const refresh = Promise.withResolvers<Response>();
    fetchMock
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(envelopeResponse(DDS, [{ id: 1 }], 1));
    const caller = new AbortController();
    const pending = runToolContract(femaQueryDataset, query, {
      context: { signal: caller.signal },
    });
    const sibling = runToolContract(femaQueryDataset, query);
    caller.abort();
    expect(errorOf(await pending).code).toBe(JsonRpcErrorCode.RequestCancelled);
    refresh.resolve(catalogResponse());
    expect((await sibling).structuredContent).toMatchObject({ rows: [{ id: 1 }] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps sparse rows on both inline surfaces and preserves a caller-sorted id', async () => {
    serveMatch(5001, (i) =>
      i === 0 ? { id: '5001', state: null } : { id: String(5001 - i), late: true },
    );
    const result = await runToolContract(femaQueryDataset, {
      ...query,
      limit: 2,
      orderby: 'id desc',
      select: 'id,state,late',
    });
    const rows = [
      { id: '5001', state: null },
      { id: '5000', late: true },
    ];
    expect(result.structuredContent).toMatchObject({
      rows,
      next_offset: 2,
      canvas_tables: [{ staged_count: 5001 }],
    });
    expect(jsonFallback((result.content[0] as { text: string }).text)).toMatchObject({
      rows,
      canvas_tables: [{ staged_count: 5001 }],
    });
    for (const url of calledUrls(fetchMock).slice(1)) {
      const params = new URL(url).searchParams;
      expect(params.get('$orderby')).toBe('id desc');
      expect(params.get('$select')).toBe('id,state,late');
    }
  });

  it('does not mask caller cancellation as an unavailable canvas', async () => {
    const caller = new AbortController();
    fetchMock
      .mockResolvedValueOnce(catalogResponse())
      .mockResolvedValueOnce(envelopeResponse(DDS, [{ id: 1 }], 2))
      .mockImplementationOnce(async () => {
        caller.abort();
        return envelopeResponse(DDS, [{ id: 1 }, { id: 2 }], 2);
      });
    const result = await runToolContract(femaQueryDataset, query, {
      context: { signal: caller.signal },
    });
    expect(errorOf(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(canvas.countForTenant(ctx)).toBe(0);
  });

  it('charges the catalog wait to the primary read and starts no staging after the deadline', async () => {
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      fetchMock
        .mockImplementationOnce(async () => {
          now.mockReturnValue(start + 29_000);
          return catalogResponse();
        })
        .mockImplementationOnce(async () => {
          now.mockReturnValue(start + 51_000);
          return envelopeResponse(DDS, [{ id: 1 }], 2);
        });
      const result = await runToolContract(femaQueryDataset, query);
      expect(result.structuredContent).toMatchObject({
        next_offset: 1,
        notice: expect.stringContaining('staging deadline elapsed'),
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(canvas.countForTenant(ctx)).toBe(0);
    } finally {
      now.mockRestore();
    }
  });

  it('returns malformed and expired canvas errors through both surfaces', async () => {
    serveMatch(3);
    for (const [canvas_id, reason] of [
      ['invalid', 'invalid_arguments'],
      ['Ab_012-xy9', 'canvas_not_found'],
    ] as const) {
      const result = await runToolContract(femaQueryDataset, { ...query, canvas_id });
      expect(errorOf(result).data.reason).toBe(reason);
      expect(contentText(result)).toContain(reason);
      if (reason === 'canvas_not_found') {
        expect(errorOf(result).data.recovery?.hint).toContain('stage: true');
        expect(contentText(result)).toContain('stage: true');
      }
    }
  });

  it('keeps inline continuation and stages sparse rows using values beyond the sniff window', async () => {
    serveMatch(1253, (i) => ({
      code: '001',
      amount: i < 1252 ? null : 1.5,
      mixed: i === 1252 ? '004' : 2,
      ...(i === 1252 ? { late: [{ a: [1] }] } : {}),
    }));
    const result = await runToolContract(femaQueryDataset, query);
    expect(result.structuredContent).toMatchObject({
      returned_count: 1,
      next_offset: 1,
      canvas_tables: [{ dataset: DDS, staged_count: 1253, truncated: false }],
    });
    const {
      canvas_id,
      canvas_tables: [{ table_name }],
    } = result.structuredContent as { canvas_id: string; canvas_tables: [{ table_name: string }] };
    const text = renderedText(contentText(result)).join(' ');
    for (const value of [canvas_id, table_name, '1253', 'false']) expect(text).toContain(value);
    const instance = await canvas.acquire(canvas_id, ctx);
    const sql = await instance.query(
      `SELECT code, amount, typeof(amount) AS kind, mixed, late FROM ${table_name} WHERE amount IS NOT NULL`,
    );
    expect(sql.rows).toEqual([
      { code: '001', amount: 1.5, kind: 'DOUBLE', mixed: '004', late: '[{"a":[1]}]' },
    ]);
    const reused = await runToolContract(femaQueryDataset, { ...query, canvas_id });
    expect(reused.structuredContent).toMatchObject({
      canvas_id,
      canvas_tables: [{ table_name: expect.not.stringMatching(table_name) }],
    });
  });
});

const BUDGET = 100_000;
/** Records the first upstream read of a page asks for when limit allows more. */
const READ_CHUNK = 500;

/** Record `i` of a wide match; `id` identifies it. */
const wideRow = (i: number, width = 300) => ({ id: i, note: 'n'.repeat(width), state: 'TX' });

/** Record `i` of a match whose table line outweighs its JSON: each `|` renders escaped as `\|`. */
const pipeRow = (i: number) => ({ id: i, note: '|'.repeat(300), state: 'TX' });

const queryParam = (url: string, name: string) => {
  const raw = new RegExp(`%24${name}=([^&]*)`).exec(url)?.[1];
  return raw === undefined ? undefined : Number(decodeURIComponent(raw));
};

/** Serve DisasterDeclarationsSummaries as an ordered match of `total` records paged by $skip/$top. */
function serveMatch(total: number, row: (i: number) => object = wideRow) {
  fetchMock.mockImplementation(
    routeFetch([
      [CATALOG_URL, () => catalogResponse()],
      [
        endpoint(DDS, 2),
        (url) => {
          const skip = queryParam(url, 'skip') ?? 0;
          const top = queryParam(url, 'top') ?? 1000;
          const size = Math.max(0, Math.min(top, total - skip));
          return envelopeResponse(
            DDS,
            Array.from({ length: size }, (_, k) => row(skip + k)),
            total,
          );
        },
      ],
    ]),
  );
}

type PageOut = {
  rows: Array<{ id: number }>;
  returned_count: number;
  total_count: number;
  next_offset?: number;
  notice?: string;
};
const page = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.structuredContent as unknown as PageOut;

/** Characters the rows of a page take on each surface: their JSON, and their table lines. */
function rowSurfaces(result: Awaited<ReturnType<typeof runToolContract>>) {
  const rows = page(result).rows;
  const rowLines = tableLines(contentText(result)).slice(2);
  return {
    json: rows.reduce((n, r) => n + JSON.stringify(r).length + 1, 0),
    text: rowLines.reduce((n, line) => n + line.length + 1, 0),
    lines: rowLines.length,
  };
}

describe('fema_query_dataset — response budget and next_offset (#46)', () => {
  it('cuts a 10,000-row page to whole rows within 100,000 characters on each surface', async () => {
    serveMatch(70_567, pipeRow);
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000 });
    expect(result.isError).not.toBe(true);
    const o = page(result);
    // A piped row's table line is longer than its JSON: | 0 | \|\|… | TX | vs {"id":0,"note":"||…","state":"TX"}.
    const line = (i: number) => `| ${i} | ${'\\|'.repeat(300)} | TX |`;
    expect(line(0).length).toBeGreaterThan(JSON.stringify(pipeRow(0)).length);
    const charge = (i: number) => Math.max(JSON.stringify(pipeRow(i)).length, line(i).length) + 2;
    let fit = 0;
    let used = 0;
    while (used + charge(fit) <= BUDGET) used += charge(fit++);
    expect(o.returned_count).toBe(fit);
    expect(o.rows.map((r) => r.id)).toEqual(Array.from({ length: fit }, (_, i) => i));
    expect(o.total_count).toBe(70_567);
    expect(o.next_offset).toBe(fit);
    const surfaces = rowSurfaces(result);
    expect(surfaces.lines).toBe(fit);
    expect(surfaces.json).toBeLessThanOrEqual(BUDGET);
    expect(surfaces.text).toBeLessThanOrEqual(BUDGET);
    const notice = `Returned ${fit} of the 70567 matching records from offset 0, the most that fit the 100,000-character response budget; continue with offset ${fit}.`;
    expect(o.notice).toBe(notice);
    expect(contentText(result)).toContain(notice);
    expect(contentText(result)).toContain(`**Next offset:** ${fit}`);
  });

  it('keeps a page whose rows charge exactly the budget, and cuts the row past it', async () => {
    // 4 rows of charge 25,000: JSON {"id":N,"note":"…"} of 24,998 characters each.
    const exact = (i: number) => ({
      id: i,
      note: 'x'.repeat(24_998 - `{"id":${i},"note":""}`.length),
    });
    expect(JSON.stringify(exact(3)).length + 2).toBe(25_000);
    serveMatch(5, exact);
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 5 });
    expect(page(result).returned_count).toBe(4);
    expect(page(result).next_offset).toBe(4);
    serveMatch(4, exact);
    const whole = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 5 });
    expect(page(whole).returned_count).toBe(4);
    expect(page(whole).next_offset).toBeUndefined();
    expect(page(whole).notice).toBeUndefined();
  });

  it('returns a single record over the budget alone, with the next offset', async () => {
    serveMatch(3, (i) => wideRow(i, 150_000));
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 3 });
    expect(page(result).rows.map((r) => r.id)).toEqual([0]);
    expect(page(result).next_offset).toBe(1);
    expect(page(result).notice).toContain(
      'the most that fit the 100,000-character response budget',
    );
  });

  it('names the next offset when limit ended the page', async () => {
    serveMatch(195, (i) => ({ id: i }));
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 3, offset: 6 });
    expect(page(result)).toMatchObject({ returned_count: 3, total_count: 195, next_offset: 9 });
    expect(page(result).notice).toBe(
      'Returned 3 of the 195 matching records from offset 6, as many as limit allows; continue with offset 9.',
    );
  });

  it('pages a match by next_offset until it is absent, every record exactly once', async () => {
    serveMatch(1_200);
    const seen: number[] = [];
    let offset: number | undefined = 0;
    let pages = 0;
    while (offset !== undefined) {
      const o = page(
        await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000, offset }),
      );
      seen.push(...o.rows.map((r) => r.id));
      expect(o.returned_count).toBeGreaterThan(0);
      offset = o.next_offset;
      pages++;
    }
    expect(pages).toBeGreaterThan(2);
    expect(seen).toEqual(Array.from({ length: 1_200 }, (_, i) => i));
  });

  /** Records the mocked endpoint served across every data request of the test. */
  const recordsServed = () =>
    calledUrls(fetchMock)
      .filter((url) => url.startsWith(endpoint(DDS, 2)))
      .reduce((n, url) => n + (queryParam(url, 'top') ?? 0), 0);

  it('reads no more upstream records than the page can hold when wide records fill it early', async () => {
    // 10,000-character records: 9 fill the budget, so a $top of 10,000 would read ~100 MB.
    serveMatch(70_567, (i) => wideRow(i, 10_000));
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000 });
    expect(page(result).returned_count).toBe(9);
    expect(page(result).next_offset).toBe(9);
    expect(recordsServed()).toBe(READ_CHUNK);
  });

  it('still fills the budget with narrow records, reading little past the page', async () => {
    serveMatch(70_567, (i) => ({ id: i }));
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000 });
    const o = page(result);
    const charge = (i: number) => Math.max(JSON.stringify({ id: i }).length, `| ${i} |`.length) + 2;
    let fit = 0;
    let used = 0;
    while (used + charge(fit) <= BUDGET) used += charge(fit++);
    expect(fit).toBeGreaterThan(READ_CHUNK);
    expect(o.returned_count).toBe(fit);
    expect(o.next_offset).toBe(fit);
    expect(o.notice).toContain('the most that fit the 100,000-character response budget');
    expect(recordsServed()).toBeLessThan(Math.ceil(fit * 1.2));
  });

  it('names neither limit nor the budget when its reads end the page short of both', async () => {
    // Narrow records after a wide first chunk: each read is sized from the wider average,
    // so the page's three reads end well under the budget and under limit.
    serveMatch(70_567, (i) => (i < READ_CHUNK ? wideRow(i, 100) : { id: i }));
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000 });
    const o = page(result);
    expect(rowSurfaces(result).json).toBeLessThan(BUDGET);
    expect(o.returned_count).toBeLessThan(10_000);
    expect(o.next_offset).toBe(o.returned_count);
    expect(o.notice).toBe(
      `Returned ${o.returned_count} of the 70567 matching records from offset 0, short of both limit and the 100,000-character response budget; continue with offset ${o.returned_count}.`,
    );
  });

  it('pages narrow records read in several chunks by next_offset, every record exactly once', async () => {
    serveMatch(30_000, (i) => ({ id: i }));
    const seen: number[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const o = page(
        await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000, offset }),
      );
      expect(o.returned_count).toBeGreaterThan(READ_CHUNK);
      seen.push(...o.rows.map((r) => r.id));
      offset = o.next_offset;
    }
    expect(seen).toEqual(Array.from({ length: 30_000 }, (_, i) => i));
  });

  it('reads no further once the page’s 50-second deadline has passed', async () => {
    let reads = 0;
    const start = Date.now();
    const now = vi.spyOn(Date, 'now');
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint(DDS, 2),
          (url) => {
            reads++;
            // The first read takes 51 seconds of the page's 50-second deadline.
            now.mockReturnValue(start + 51_000);
            const top = queryParam(url, 'top') ?? 0;
            return envelopeResponse(
              DDS,
              Array.from({ length: top }, (_, i) => ({ id: i })),
              70_567,
            );
          },
        ],
      ]),
    );
    now.mockReturnValue(start);
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000 });
    now.mockRestore();
    expect(reads).toBe(1);
    expect(page(result).returned_count).toBe(READ_CHUNK);
    expect(page(result).notice).toContain('OpenFEMA did not return the rest of this page');
  });

  it('keeps the first chunk as the page when the read for the rest fails, naming the next offset', async () => {
    let reads = 0;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint(DDS, 2),
          (url) => {
            reads++;
            if (reads > 1) return jsonResponse(400, { error: [{ message: 'bad' }] });
            const top = queryParam(url, 'top') ?? 0;
            return envelopeResponse(
              DDS,
              Array.from({ length: top }, (_, i) => ({ id: i })),
              70_567,
            );
          },
        ],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: DDS, limit: 10_000 });
    expect(result.isError).not.toBe(true);
    const o = page(result);
    expect(reads).toBe(2);
    expect(o.returned_count).toBe(READ_CHUNK);
    expect(o.next_offset).toBe(READ_CHUNK);
    expect(o.notice).toContain(`continue with offset ${READ_CHUNK}`);
    expect(o.notice).toContain('OpenFEMA did not return the rest of this page');
    expect(o.notice).not.toContain('as many as limit allows');
  });

  it('a call at the default limit reads its page in one request', async () => {
    serveMatch(70_567, (i) => ({ id: i }));
    await runToolContract(femaQueryDataset, { dataset: DDS });
    expect(recordsServed()).toBe(100);
    expect(calledUrls(fetchMock).filter((u) => u.startsWith(endpoint(DDS, 2)))).toHaveLength(1);
  });

  it('sets no next_offset on the last page or on an empty page past the end', async () => {
    serveMatch(195, (i) => ({ id: i }));
    const last = page(
      await runToolContract(femaQueryDataset, { dataset: DDS, limit: 100, offset: 100 }),
    );
    expect(last).toMatchObject({ returned_count: 95 });
    expect(last.next_offset).toBeUndefined();
    expect(last.notice).toBeUndefined();
    const past = page(await runToolContract(femaQueryDataset, { dataset: DDS, offset: 195 }));
    expect(past.next_offset).toBeUndefined();
    expect(past.notice).toContain('last valid offset is 194');
  });
});

describe('fema_query_dataset — retired and deprecated dataset versions (#51)', () => {
  const HMA = 'HazardMitigationAssistanceProjects';
  const COMMUNITY = 'NfipCommunityLayerComprehensive';
  const catalog = () =>
    catalogResponse([
      ...CATALOG_ROWS,
      { name: HMA, version: 4, webService: `https://www.fema.gov/api/open/v4/${HMA}` },
      { name: COMMUNITY, version: 1, webService: `https://www.fema.gov/api/open/v1/${COMMUNITY}` },
    ]);
  /** The live v4 deprecation block (captured 2026-10-16), message trailing spaces included. */
  const RETIRED = {
    depDate: '2026-10-15T00:00:00.000Z',
    depApiMessage:
      'This dataset has been combined with the HMA Subapplications dataset. The Hazard Mitigation Assistance Projects prior version, V4, has been deprecated and is frozen as of August 31, 2026. It will remain until October 15, 2026, at which time it will no longer be available.  ',
    depNewUrl: 'https://www.fema.gov/openfema-data-page/hma-subapplications-v2',
    depWebMessage: 'This dataset has been combined with the HMA Subapplications dataset.',
  };
  /** The live v1 deprecation block (captured 2026-10-16): a future date and no replacement. */
  const DEPRECATED = {
    depDate: '2099-11-09T00:00:00.000Z',
    depApiMessage:
      'This dataset is deprecated. The data is frozen as of December 2004. It will remain until November 09, 2026, at which time it will no longer be available.',
    depNewUrl: null,
    depWebMessage: 'This dataset is deprecated.',
  };
  const envelope = (entity: string, rows: unknown[], count: number, dep: object) =>
    jsonResponse(200, {
      metadata: { count, entityname: entity, version: 'v4', DeprecationInformation: dep },
      [entity]: rows,
    });

  it('a retired version answering with no records → dataset_not_served quoting its message and replacement', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalog()],
        [endpoint(HMA, 4), () => envelope(HMA, [], 56_410, RETIRED)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: HMA, limit: 50 });
    expect(result.isError).toBe(true);
    const error = errorOf(result);
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('dataset_not_served');
    const text = contentText(result);
    for (const surface of [error.message, text]) {
      expect(surface).toContain(RETIRED.depApiMessage.trim());
      expect(surface).toContain(RETIRED.depNewUrl);
      expect(surface).toContain(HMA);
      expect(surface).not.toMatch(/past the end|last valid offset/);
    }
    expect(error.data.recovery?.hint).toContain(RETIRED.depNewUrl);
    expect(text).toContain('reason dataset_not_served');
  });

  it('a retired version whose replacement page the catalog lists → the hint names the replacement dataset', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [
          CATALOG_URL,
          () =>
            catalogResponse([
              ...CATALOG_ROWS,
              { name: HMA, version: 4, webService: `https://www.fema.gov/api/open/v4/${HMA}` },
              {
                name: 'HmaSubapplications',
                version: 2,
                webService: 'https://www.fema.gov/api/open/v2/HmaSubapplications',
                // The live catalog links the page in a different letter case than depNewUrl.
                dataDictionary: 'https://www.fema.gov/openfema-data-page/HMA-Subapplications-v2',
              },
            ]),
        ],
        [endpoint(HMA, 4), () => envelope(HMA, [], 56_410, RETIRED)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: HMA, limit: 50 });
    const error = errorOf(result);
    expect(error.data.reason).toBe('dataset_not_served');
    expect(error.data.recovery?.hint).toContain(
      'Query its replacement, HmaSubapplications, with fema_query_dataset',
    );
    for (const surface of [error.message, contentText(result)]) {
      expect(surface).toContain(`Replacement dataset: HmaSubapplications (${RETIRED.depNewUrl}).`);
    }
  });

  it('a deprecated version still answering with records → the records plus its message as a notice', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalog()],
        [endpoint(COMMUNITY, 1), () => envelope(COMMUNITY, [{ id: 1 }], 51_943, DEPRECATED)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: COMMUNITY, limit: 1 });
    expect(result.isError).not.toBe(true);
    const o = page(result);
    expect(o).toMatchObject({ rows: [{ id: 1 }], total_count: 51_943, next_offset: 1 });
    expect(o.notice).toBe(
      `Returned 1 of the 51943 matching records from offset 0, as many as limit allows; continue with offset 1. OpenFEMA has deprecated this version of "${COMMUNITY}", to be retired on 2099-11-09. OpenFEMA's notice: ${DEPRECATED.depApiMessage}`,
    );
    expect(contentText(result)).toContain(o.notice);
  });
  it('preserves Markdown-active upstream deprecation text in raw and rendered notices (#67)', async () => {
    const message = '*literal* <b>retired</b> &amp; [notice]';
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalog()],
        [
          endpoint(COMMUNITY, 1),
          () => envelope(COMMUNITY, [{ id: 1 }], 1, { ...DEPRECATED, depApiMessage: message }),
        ],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: COMMUNITY, limit: 1 });
    expect(result.isError).not.toBe(true);
    expect(page(result).notice).toContain(message);
    expect(renderedText(contentText(result)).join('\n')).toContain(message);
  });

  it('a retired version paged past its count keeps the past-the-end notice and adds its message', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalog()],
        [endpoint(HMA, 4), () => envelope(HMA, [], 56_410, RETIRED)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, { dataset: HMA, offset: 56_410 });
    expect(result.isError).not.toBe(true);
    expect(page(result).notice).toBe(
      `Offset 56410 is past the end of the 56410 matching records; the last valid offset is 56409. OpenFEMA has deprecated this version of "${HMA}", retired on 2026-10-15. OpenFEMA's notice: ${RETIRED.depApiMessage.trim()} Replacement: ${RETIRED.depNewUrl}`,
    );
  });
});

describe('fema_query_dataset — unknown-field sample-row listing (#81, #84)', () => {
  const IPAWS = 'IpawsArchivedAlerts';
  const FEMA_REGIONS = 'FemaRegions';
  const EXTENDED_CATALOG = [
    ...CATALOG_ROWS,
    {
      name: IPAWS,
      version: 1,
      webService: 'https://www.fema.gov/api/open/v1/IpawsArchivedAlerts',
    },
    {
      name: FEMA_REGIONS,
      version: 2,
      webService: 'https://www.fema.gov/api/open/v2/FemaRegions',
    },
  ];
  const DDS_FIELDS = ['declarationDate', 'disasterNumber', 'state'];
  const sampleUrl = (entity: string, version: number) => `${endpoint(entity, version)}%24top=1`;
  const sampleEnvelope = (entity: string, row: Record<string, unknown>, version = 'v2') =>
    envelopeResponse(entity, [row], 0, version);

  const IPAWS_ROW = {
    originalMessage: '<alert/>',
    identifier: 'urn:oid:2.49.0.1.840.0.1',
    sender: 'w-nws.webmaster@noaa.gov',
    sent: '2021-12-30T14:58:00.000Z',
    status: 'Actual',
    msgType: 'Cancel',
    source: null,
    scope: 'Public',
    restriction: null,
    addresses: null,
    code: ['IPAWSv1.0'],
    note: null,
    searchGeometry: null,
    incidents: null,
    cogId: 200032,
    id: '8598c5d4-0ec4-4c3a-b8ef-c741399047dd',
    xmlns: 'urn:oasis:names:tc:emergency:cap:1.2',
    info: [{ event: 'Freeze Warning', severity: 'Minor', eventCode: [{ value: 'FZW' }] }],
  };
  const IPAWS_FIELDS = Object.keys(IPAWS_ROW).sort();

  const DATASETS_ROW = {
    identifier: 'openfema-39',
    name: 'NfipCommunityStatusBook',
    title: 'NFIP Community Status Book',
    description: 'Community status book.',
    webService: 'https://www.fema.gov/api/open/v1/NfipCommunityStatusBook',
    dataDictionary: 'https://www.fema.gov/openfema-data-page/nfip-community-status-book-v1',
    keyword: ['NFIP'],
    modified: '2026-07-28T00:00:00.000Z',
    publisher: 'FEMA/Resilience/FIMA',
    contactPoint: 'OpenFEMA',
    mbox: 'openfema@fema.gov',
    accessLevel: 'public',
    landingPage: 'https://www.fema.gov/floodplain-management',
    temporal: '1968-01-01/',
    api: true,
    version: 1,
    bureauCode: ['024:70'],
    programCode: ['024:039'],
    accessLevelComment: null,
    license: null,
    spatial: null,
    theme: 'National Flood Insurance Program',
    dataQuality: 'true',
    accrualPeriodicity: 'R/P1D',
    language: 'en-US',
    primaryITInvestmentUII: null,
    references: null,
    issued: '1968-01-01T00:00:00.000Z',
    systemOfRecords: null,
    recordCount: 25144,
    depDate: null,
    depApiMessage: null,
    depWebMessage: null,
    depNewURL: null,
    hash: '0d6f032c9a7a76de97bb510ad0374904e7793775',
    lastRefresh: '2026-12-14T17:21:45.226Z',
    id: 'f4cc7448-a10f-4ac9-8f96-f43bfa9f3d22',
    lastDataSetRefresh: '2026-12-28T18:48:24.104Z',
    distribution: [{ format: 'csv', accessURL: 'https://example.test/a.csv', datasetSize: 'tiny' }],
  };
  const DATASETS_FIELDS = Object.keys(DATASETS_ROW).sort();

  const FEMA_REGIONS_ROW = {
    name: 'Region 1',
    region: 1,
    address: '99 High Street',
    city: 'Boston',
    state: 'MA',
    zipCode: '02110',
    states: ['CT', 'MA'],
    loc: { type: 'Point', coordinates: [-71.055, 42.354] },
    regionGeometry: { type: 'MultiPolygon', coordinates: [] },
    lastRefresh: '2026-12-14T17:21:45.258Z',
    hash: 'abc123',
    id: 'region-1-id',
  };
  const FEMA_REGIONS_FIELDS = Object.keys(FEMA_REGIONS_ROW).sort();

  it('documents limit: 1 sample-row inspection and DataSetFields caveat in tool description', () => {
    expect(femaQueryDataset.description).toContain('limit: 1');
    expect(femaQueryDataset.description).toContain('DataSetFields');
    expect(femaQueryDataset.description).toContain('openFemaDataSet');
    expect(femaQueryDataset.description).toContain('datasetVersion');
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
      'unquoted filter string',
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
    'lists available fields on both surfaces for unknown %s field and reuses the cache',
    async (_label, input, body, reason, code) => {
      fetchMock.mockImplementation(
        routeFetch([
          [CATALOG_URL, () => catalogResponse()],
          [sampleUrl(DDS, 2), () => sampleEnvelope(DDS, DDS_ROW)],
          [endpoint(DDS, 2), () => jsonResponse(400, body)],
        ]),
      );

      const result = await runToolContract(femaQueryDataset, { dataset: DDS, ...input, limit: 1 });
      expect(result.isError).toBe(true);
      const error = errorOf(result) as ErrorEnvelope & { data: { availableFields?: string[] } };
      const text = renderedText(contentText(result)).join('\n');
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data.reason).toBe(reason);
      expect(error.data.code).toBe(code);
      expect(error.data.availableFields).toEqual(DDS_FIELDS);
      for (const surface of [error.message, text]) {
        expect(surface).toContain(`Available fields (3): ${DDS_FIELDS.join(', ')}.`);
      }
      expect(error.data.recovery?.hint).toContain('available fields listed above');
      expect(text).toContain(error.data.recovery?.hint ?? '');
      expect(text).not.toContain('limit 1');
      expect(text).not.toContain('limit: 1');
      if (reason === 'invalid_filter') {
        expect(error.data.recovery?.hint).toContain("state eq 'TX', not state eq TX");
      }

      // Repeat call on the same dataset uses the cached fields (0 extra sample-row calls).
      const repeat = await runToolContract(femaQueryDataset, { dataset: DDS, ...input, limit: 1 });
      const repeatError = errorOf(repeat) as ErrorEnvelope & {
        data: { availableFields?: string[] };
      };
      expect(repeatError.data.availableFields).toEqual(DDS_FIELDS);
      expect(calledUrls(fetchMock).filter((u) => u === sampleUrl(DDS, 2))).toHaveLength(1);
    },
  );

  it('surfaces IpawsArchivedAlerts filter eventCode and orderby "info desc" rejections accurately on both surfaces', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse(EXTENDED_CATALOG)],
        [sampleUrl(IPAWS, 1), () => sampleEnvelope(IPAWS, IPAWS_ROW, 'v1')],
        [
          `${endpoint(IPAWS, 1)}%24inlinecount=allpages&%24filter=eventCode`,
          () =>
            jsonResponse(400, {
              error: [
                {
                  name: 'OData Query Parser Error',
                  code: 'OF_OQP_002',
                  type: '$filter criteria error',
                  message:
                    'Field "eventCode" not found in the model path IpawsArchivedAlerts.  Please check that the fields are valid.',
                },
              ],
            }),
        ],
        [
          `${endpoint(IPAWS, 1)}%24inlinecount=allpages&%24orderby=info`,
          () =>
            jsonResponse(400, {
              error: [
                {
                  name: 'OData Query Parser Error',
                  code: 'OF_OQP_001',
                  type: '$orderby criteria error',
                  message:
                    'Field "info" not found in the data model.  Please check to ensure the fields are valid.',
                },
              ],
            }),
        ],
        [
          `${endpoint(IPAWS, 1)}%24inlinecount=allpages&%24select=id%2Cseverity`,
          () =>
            jsonResponse(400, {
              error: [
                {
                  name: 'OData Query Parser Error',
                  code: 'OF_OQP_003',
                  type: '$select criteria error',
                  message:
                    'Criteria includes field "severity" not found in the data model.  Please check to ensure the fields are valid.',
                },
              ],
            }),
        ],
      ]),
    );

    const filterResult = await runToolContract(femaQueryDataset, {
      dataset: IPAWS,
      filter: "eventCode eq 'TOR'",
      limit: 1,
    });
    const filterError = errorOf(filterResult) as ErrorEnvelope & {
      data: { availableFields?: string[] };
    };
    const filterText = renderedText(contentText(filterResult)).join('\n');
    expect(filterError.data.reason).toBe('invalid_filter');
    expect(filterError.data.availableFields).toEqual(IPAWS_FIELDS);
    expect(filterError.data.availableFields).not.toContain('eventCode');
    expect(filterError.data.availableFields).not.toContain('references');
    expect(filterText).toContain(`Available fields (18): ${IPAWS_FIELDS.join(', ')}.`);
    expect(filterError.data.recovery?.hint).not.toContain('limit: 1');

    const orderbyResult = await runToolContract(femaQueryDataset, {
      dataset: IPAWS,
      orderby: 'info desc',
      limit: 1,
    });
    const orderbyError = errorOf(orderbyResult) as ErrorEnvelope & {
      data: { availableFields?: string[] };
    };
    const orderbyText = renderedText(contentText(orderbyResult)).join('\n');
    const withoutInfo = IPAWS_FIELDS.filter((name) => name !== 'info');
    expect(orderbyError.data.reason).toBe('invalid_orderby');
    expect(orderbyError.data.availableFields).toEqual(withoutInfo);
    expect(orderbyError.data.availableFields).not.toContain('info');
    expect(orderbyText).toContain(`Available fields (17): ${withoutInfo.join(', ')}.`);
    expect(orderbyError.data.recovery?.hint).toContain('limit: 1');
    expect(orderbyText).toContain('limit: 1');

    // Subsequent select error gets all 18 keys (cache unmutated) with 0 extra sample-row lookups.
    const selectResult = await runToolContract(femaQueryDataset, {
      dataset: IPAWS,
      select: 'id,severity',
      limit: 1,
    });
    const selectError = errorOf(selectResult) as ErrorEnvelope & {
      data: { availableFields?: string[] };
    };
    expect(selectError.data.availableFields).toEqual(IPAWS_FIELDS);
    expect(selectError.data.availableFields).toContain('info');
    expect(renderedText(contentText(selectResult)).join('\n')).toContain(
      `Available fields (18): ${IPAWS_FIELDS.join(', ')}.`,
    );
    expect(calledUrls(fetchMock).filter((u) => u === sampleUrl(IPAWS, 1))).toHaveLength(1);
  });

  it('lists 39 DataSets keys with distribution on both surfaces and shares cache across OpenFemaDataSets', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [
          sampleUrl('OpenFemaDataSets', 1),
          () => sampleEnvelope('OpenFemaDataSets', DATASETS_ROW, 'v1'),
        ],
        [
          `${endpoint('OpenFemaDataSets', 1)}%24inlinecount=allpages&%24select=accessURL`,
          () =>
            jsonResponse(400, {
              error: [
                {
                  name: 'OData Query Parser Error',
                  code: 'OF_OQP_003',
                  type: '$select criteria error',
                  message:
                    'Criteria includes field "accessURL" not found in the data model.  Please check to ensure the fields are valid.',
                },
              ],
            }),
        ],
        [
          `${endpoint('DataSets', 1)}%24inlinecount=allpages&%24select=format`,
          () =>
            jsonResponse(400, {
              error: [
                {
                  name: 'OData Query Parser Error',
                  code: 'OF_OQP_003',
                  type: '$select criteria error',
                  message:
                    'Criteria includes field "format" not found in the data model.  Please check to ensure the fields are valid.',
                },
              ],
            }),
        ],
        [CATALOG_URL, () => catalogResponse()],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: 'OpenFemaDataSets',
      select: 'accessURL',
      limit: 1,
    });
    const error = errorOf(result) as ErrorEnvelope & { data: { availableFields?: string[] } };
    expect(error.data.availableFields).toEqual(DATASETS_FIELDS);
    expect(error.data.availableFields).toContain('distribution');
    expect(error.data.availableFields).not.toContain('accessURL');
    expect(renderedText(contentText(result)).join('\n')).toContain(
      `Available fields (39): ${DATASETS_FIELDS.join(', ')}.`,
    );

    const aliasResult = await runToolContract(femaQueryDataset, {
      dataset: 'DataSets',
      select: 'format',
      limit: 1,
    });
    const aliasError = errorOf(aliasResult) as ErrorEnvelope & {
      data: { availableFields?: string[] };
    };
    expect(aliasError.data.availableFields).toEqual(DATASETS_FIELDS);
    expect(calledUrls(fetchMock).filter((u) => u === sampleUrl('DataSets', 1))).toHaveLength(0);
    expect(
      calledUrls(fetchMock).filter((u) => u === sampleUrl('OpenFemaDataSets', 1)),
    ).toHaveLength(1);
  });

  it('retains FemaRegions loc and regionGeometry on both surfaces', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse(EXTENDED_CATALOG)],
        [sampleUrl(FEMA_REGIONS, 2), () => sampleEnvelope(FEMA_REGIONS, FEMA_REGIONS_ROW, 'v2')],
        [endpoint(FEMA_REGIONS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: FEMA_REGIONS,
      select: 'bogusField',
      limit: 1,
    });
    const error = errorOf(result) as ErrorEnvelope & { data: { availableFields?: string[] } };
    expect(error.data.availableFields).toEqual(FEMA_REGIONS_FIELDS);
    const text = renderedText(contentText(result)).join('\n');
    expect(text).toContain('loc');
    expect(text).toContain('regionGeometry');
  });

  it('lists 16 DataSetFields keys including srid on both surfaces without recursion', async () => {
    const fieldsRow = {
      datasetId: 'openfema-95',
      openFemaDataSet: 'NfipClaims',
      datasetVersion: 3,
      name: 'asOfDate',
      title: 'As of Date',
      description: 'Effective date.',
      type: 'datetime',
      sortOrder: 2,
      isSearchable: true,
      isNestedObject: false,
      isNullable: true,
      primaryKey: false,
      id: 'd2815d75-f529-4c5d-be03-758e8342173a',
      lastRefresh: '2026-12-14T17:21:45.258Z',
      hash: 'ad60120cdc07ab96e0c8ab70785889a3abd26ed2',
      srid: null,
    };
    const expected = Object.keys(fieldsRow).sort();
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [sampleUrl('DataSetFields', 1), () => sampleEnvelope('DataSetFields', fieldsRow, 'v1')],
        [
          `${endpoint('DataSetFields', 1)}%24inlinecount=allpages&%24select=bogusField`,
          () => jsonResponse(400, ERROR_BODIES.selectUnknownField),
        ],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: 'DataSetFields',
      select: 'bogusField',
      limit: 1,
    });
    const error = errorOf(result) as ErrorEnvelope & { data: { availableFields?: string[] } };
    expect(error.data.availableFields).toEqual(expected);
    expect(error.data.availableFields).toHaveLength(16);
    expect(error.data.availableFields).toContain('srid');
    expect(renderedText(contentText(result)).join('\n')).toContain(
      `Available fields (16): ${expected.join(', ')}.`,
    );
    expect(calledUrls(fetchMock)).toHaveLength(3);
  });

  it('preserves Markdown-active field names literally on both surfaces (including rejected sampled keys)', async () => {
    const weirdRow = { '*star*': 1, '<b>tag</b>': 2, plain: 3 };
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [sampleUrl(DDS, 2), () => sampleEnvelope(DDS, weirdRow)],
        [
          `${endpoint(DDS, 2)}%24inlinecount=allpages&%24select=bogusField`,
          () => jsonResponse(400, ERROR_BODIES.selectUnknownField),
        ],
        [
          `${endpoint(DDS, 2)}%24inlinecount=allpages&%24orderby=${encodeURIComponent('*star*')}`,
          () =>
            jsonResponse(400, {
              error: [
                {
                  name: 'OData Query Parser Error',
                  code: 'OF_OQP_001',
                  type: '$orderby criteria error',
                  message: 'Field "*star*" not found in the data model.',
                },
              ],
            }),
        ],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      select: 'bogusField',
      limit: 1,
    });
    const error = errorOf(result) as ErrorEnvelope & { data: { availableFields?: string[] } };
    expect(error.data.availableFields).toEqual(['*star*', '<b>tag</b>', 'plain']);
    const rendered = renderedText(contentText(result)).join('\n');
    for (const name of ['*star*', '<b>tag</b>', 'plain']) expect(rendered).toContain(name);

    const rejectedSampled = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      orderby: '*star* desc',
      limit: 1,
    });
    const rejectedError = errorOf(rejectedSampled) as ErrorEnvelope & {
      data: { availableFields?: string[] };
    };
    expect(rejectedError.data.availableFields).toEqual(['<b>tag</b>', 'plain']);
    const rejectedRendered = renderedText(contentText(rejectedSampled)).join('\n');
    expect(rejectedRendered).toContain('*star*');
    expect(rejectedRendered).toContain('limit: 1');
  });

  it('degrades to static contract recovery when sample-row lookup fails', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [sampleUrl(DDS, 2), () => new Response('down', { status: 500 })],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      select: 'bogusField',
      limit: 1,
    });
    const error = errorOf(result) as ErrorEnvelope & { data: { availableFields?: string[] } };
    expect(error.data).not.toHaveProperty('availableFields');
    expect(error.data.recovery?.hint).toBe(recovery('invalid_select'));
    expect(renderedText(contentText(result)).join('\n')).toContain(recovery('invalid_select'));
  });

  it('triggers zero sample-row lookups on non-unknown-field 400s', async () => {
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [sampleUrl(DDS, 2), () => sampleEnvelope(DDS, DDS_ROW)],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.filterFyDeclaredOverflow)],
      ]),
    );
    const result = await runToolContract(femaQueryDataset, {
      dataset: DDS,
      filter: 'fyDeclared eq 40000',
      limit: 1,
    });
    const error = errorOf(result) as ErrorEnvelope & { data: { availableFields?: string[] } };
    expect(error.data.reason).toBe('invalid_filter');
    expect(error.data).not.toHaveProperty('availableFields');
    expect(calledUrls(fetchMock).filter((u) => u === sampleUrl(DDS, 2))).toHaveLength(0);
  });

  it('surfaces caller cancellation during sample-row lookup as RequestCancelled with exact reason', async () => {
    const controller = new AbortController();
    const reason = new DOMException('Caller cancelled', 'AbortError');
    let fetchAbortReason: unknown;
    fetchMock.mockImplementation(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          sampleUrl(DDS, 2),
          (_url, options) =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener(
                'abort',
                () => {
                  fetchAbortReason = options.signal?.reason;
                  reject(options.signal?.reason);
                },
                { once: true },
              );
            }),
        ],
        [endpoint(DDS, 2), () => jsonResponse(400, ERROR_BODIES.selectUnknownField)],
      ]),
    );

    const pending = runToolContract(
      femaQueryDataset,
      { dataset: DDS, select: 'bogusField', limit: 1 },
      { context: { signal: controller.signal } },
    );
    await vi.waitFor(() =>
      expect(calledUrls(fetchMock).filter((u) => u === sampleUrl(DDS, 2))).toHaveLength(1),
    );
    controller.abort(reason);
    const result = await pending;
    expect(fetchAbortReason).toBe(reason);
    expect(errorOf(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(errorOf(result).message).toBe('Caller cancelled');
    expect(renderedText(contentText(result)).join('\n')).toContain('Caller cancelled');
  });
});
