/**
 * @fileoverview Exercise FEMA SQL tool error envelopes and result rendering against real DuckDB.
 * @module tests/tools/canvas-engine-contract.test
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { CanvasRegistry, DataCanvas, DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { femaDataframeDescribe } from '@/mcp-server/tools/definitions/fema-dataframe-describe.tool.js';
import { femaDataframeQuery } from '@/mcp-server/tools/definitions/fema-dataframe-query.tool.js';
import { setCanvas } from '@/services/canvas/canvas-accessor.js';
import { jsonFallback, renderedText } from '../helpers/rendered-markdown.js';

type ErrorEnvelope = {
  code: number;
  data: { reason?: string; recovery?: { hint?: string } };
};

function contentText(result: { content: unknown[] }): string {
  return (result.content as Array<{ text?: string }>).map((block) => block.text ?? '').join('\n');
}

/** A canvas on the server's default export root. */
function newCanvas() {
  const provider = new DuckdbProvider({
    defaultRowLimit: 100,
    exportRootPath: './.canvas-exports',
    memoryLimitMb: 64,
    schemaSniffRows: 10,
  });
  return new DataCanvas(provider, new CanvasRegistry(provider));
}

it('advertises and returns the DuckDB data-conversion reason on both client surfaces', async () => {
  const canvas = newCanvas();
  const context = createMockContext();
  setCanvas(canvas);
  try {
    const instance = await canvas.acquire(undefined, context);
    await instance.registerTable('claims', [{ amount: 'bad' }, { amount: '2' }]);
    const result = await runToolContract(
      femaDataframeQuery,
      { canvas_id: instance.canvasId, sql: 'SELECT CAST(amount AS INTEGER) FROM claims' },
      { context: { tenantId: 'default' } },
    );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'sql_execution_error',
          recovery: { hint: expect.stringContaining('TRY_CAST') },
        },
      },
    });
    expect(JSON.stringify(result.content)).toContain('TRY_CAST');
    expect(femaDataframeQuery.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'sql_execution_error', thrownBy: 'service' }),
      ]),
    );
    const success = await runToolContract(
      femaDataframeQuery,
      {
        canvas_id: instance.canvasId,
        sql: 'SELECT TRY_CAST(amount AS INTEGER) AS amount FROM claims',
      },
      { context: { tenantId: 'default' } },
    );
    expect(success.isError).not.toBe(true);
    expect(success.structuredContent).toMatchObject({
      rows: [{ amount: null }, { amount: 2 }],
      row_count: 2,
    });
    expect(JSON.stringify(success.content)).toContain('2');
  } finally {
    setCanvas(undefined);
    await canvas.shutdown(context);
  }
});

describe('fema_dataframe_query against a real DuckDB canvas', () => {
  const canvas = newCanvas();
  const context = createMockContext();
  let canvasId = '';

  beforeAll(async () => {
    setCanvas(canvas);
    const instance = await canvas.acquire(undefined, context);
    canvasId = instance.canvasId;
    await instance.registerTable('claims', [
      { county_code: '48201', amount: '2' },
      { county_code: '48157', amount: '5' },
    ]);
  });

  afterAll(async () => {
    setCanvas(undefined);
    await canvas.shutdown(context);
  });

  const run = (sql: string, id = canvasId) =>
    runToolContract(
      femaDataframeQuery,
      { canvas_id: id, sql },
      { context: { tenantId: 'default' } },
    );

  it.each(['query', 'sql'])('runs %s through the same read-only SQL gate (#71)', async (key) => {
    const execute = (sql: string) =>
      runToolContract<AnyToolDefinition>(
        femaDataframeQuery,
        { canvas_id: canvasId, [key]: sql },
        { context: { tenantId: 'default' } },
      );
    const result = await execute("SELECT amount FROM claims WHERE county_code = '48201'");
    expect(result.structuredContent).toEqual({
      canvas_id: canvasId,
      row_count: 1,
      rows: [{ amount: '2' }],
    });
    expect(renderedText(contentText(result))).toEqual([
      `1 rows | Canvas: ${canvasId}`,
      'amount',
      '2',
    ]);
    const blocked = await execute('DELETE FROM claims');
    expect(blocked.structuredContent).toMatchObject({
      error: { data: { reason: 'non_select_statement' } },
    });
    expect(contentText(blocked)).toContain('non_select_statement');
  });

  it.each(['//', '%'])(
    'supports NULL on zero divisors with TRY for integer %s',
    async (operator) => {
      const expression = `4 ${operator} CAST(amount AS INTEGER)`;
      const result = await run(
        `SELECT TRY(${expression}) AS n FROM (VALUES (0), (2)) AS t(amount) ORDER BY amount`,
      );
      expect(result.structuredContent).toMatchObject({
        rows: [{ n: null }, { n: operator === '//' ? 2 : 0 }],
      });
      expect(contentText(result)).toContain('| null |');
      const failed = await run(`SELECT 4 ${operator} 0 AS n`);
      expect(failed.structuredContent).toMatchObject({
        error: { data: { reason: 'sql_execution_error' } },
      });
    },
  );

  it('shows the columns of a staged table', async () => {
    const result = await run('SHOW claims');
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      row_count: 2,
      rows: [
        { column_name: 'county_code', column_type: 'VARCHAR' },
        { column_name: 'amount', column_type: 'VARCHAR' },
      ],
    });
    expect(renderedText(contentText(result))).toEqual(
      expect.arrayContaining(['column_name', 'column_type', 'county_code', 'amount', 'VARCHAR']),
    );
  });

  it.each(['range(1, 3)', 'generate_series(1, 2)'])(
    'uses %s to group staged claims by integer amount',
    async (series) => {
      const result = await run(
        `WITH amounts AS (SELECT value FROM ${series} AS s(value))
         SELECT value AS amount, COUNT(claims.amount) AS claims
         FROM amounts LEFT JOIN claims ON value = CAST(claims.amount AS INTEGER)
         GROUP BY value ORDER BY value`,
      );
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        row_count: 2,
        rows: [
          { amount: '1', claims: '0' },
          { amount: '2', claims: '1' },
        ],
      });
      expect(renderedText(contentText(result))).toEqual([
        `2 rows | Canvas: ${canvasId}`,
        'amount',
        'claims',
        '1',
        '0',
        '2',
        '1',
      ]);
    },
  );

  it.each([
    ['invalid_sql', JsonRpcErrorCode.ValidationError, 'SELECT flood_zone FROM claims'],
    ['missing_table', JsonRpcErrorCode.NotFound, 'SELECT * FROM no_such_table'],
    ['non_select_statement', JsonRpcErrorCode.ValidationError, 'DROP TABLE claims'],
    ['multi_statement', JsonRpcErrorCode.ValidationError, 'SELECT 1; SELECT 2'],
    ['denied_function', JsonRpcErrorCode.ValidationError, "SELECT current_setting('threads')"],
    [
      'plan_operator_not_allowed',
      JsonRpcErrorCode.ValidationError,
      'SELECT * FROM information_schema.tables',
    ],
    ['sql_read_only', JsonRpcErrorCode.ValidationError, "SELECT * FROM 'claims.csv'"],
    ['non_select_statement', JsonRpcErrorCode.ValidationError, "COPY (SELECT 1) TO 'x.csv'"],
    [
      'sql_execution_error',
      JsonRpcErrorCode.ValidationError,
      'SELECT CAST(county_code AS TINYINT) FROM claims',
    ],
  ])(
    '%s: declared, and returned with a recovery hint on both surfaces (#38)',
    async (reason, code, sql) => {
      const result = await run(sql);
      expect(result.isError).toBe(true);
      const error = (result.structuredContent as { error: ErrorEnvelope }).error;
      expect(error.code).toBe(code);
      expect(error.data.reason).toBe(reason);
      expect(error.data.recovery?.hint).toEqual(expect.stringMatching(/\S/));
      expect(contentText(result)).toMatch(/^Recovery: \S/m);
      expect(femaDataframeQuery.errors).toContainEqual(
        expect.objectContaining({ reason, code, thrownBy: 'service' }),
      );
    },
  );

  it('canvas_not_found: an unknown canvas_id is declared and returned with a recovery hint (#38)', async () => {
    const result = await run('SELECT 1', 'AAAAAAAAAA');
    const error = (result.structuredContent as { error: ErrorEnvelope }).error;
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('canvas_not_found');
    expect(error.data.recovery?.hint).toEqual(expect.stringMatching(/\S/));
    expect(contentText(result)).toMatch(/^Recovery: \S/m);
    expect(femaDataframeQuery.errors).toContainEqual(
      expect.objectContaining({
        reason: 'canvas_not_found',
        code: JsonRpcErrorCode.NotFound,
        thrownBy: 'service',
      }),
    );
  });

  it('explains how to restage a generic dataset after a missing canvas or table', async () => {
    for (const result of [
      await run('SELECT 1', 'AAAAAAAAAA'),
      await runToolContract(femaDataframeDescribe, { canvas_id: 'AAAAAAAAAA' }),
      await run('SELECT * FROM no_such_table'),
    ]) {
      const error = (result.structuredContent as { error: ErrorEnvelope }).error;
      for (const surface of [error.data.recovery?.hint, contentText(result)]) {
        expect(surface).toContain('fema_query_dataset');
        expect(surface).toContain('stage: true');
      }
    }
  });

  it('a refused COPY writes no file', async () => {
    await run("COPY (SELECT 1) TO 'x.csv'");
    expect(existsSync(join(process.cwd(), 'x.csv'))).toBe(false);
  });

  it('preserves DuckDB structs, lists, NULL, empty strings, pipes, and line breaks (#43, #67)', async () => {
    const result = await run(
      "SELECT {'county': county_code} AS loss, 'a|b' AS note, NULL AS n, '' AS e, [1, 2] AS arr, " +
        "'line1' || chr(10) || 'line2' AS nl FROM claims ORDER BY county_code LIMIT 2",
    );
    expect(result.isError).not.toBe(true);
    expect((result.structuredContent as { rows: unknown[] }).rows).toEqual([
      { loss: { county: '48157' }, note: 'a|b', n: null, e: '', arr: [1, 2], nl: 'line1\nline2' },
      { loss: { county: '48201' }, note: 'a|b', n: null, e: '', arr: [1, 2], nl: 'line1\nline2' },
    ]);
    expect(jsonFallback(contentText(result))).toEqual({
      canvas_id: canvasId,
      row_count: 2,
      rows: [
        { loss: { county: '48157' }, note: 'a|b', n: null, e: '', arr: [1, 2], nl: 'line1\nline2' },
        { loss: { county: '48201' }, note: 'a|b', n: null, e: '', arr: [1, 2], nl: 'line1\nline2' },
      ],
    });

    const header = await run('SELECT 1 AS "a|b", 2 AS c');
    expect(renderedText(contentText(header))).toEqual([
      `1 rows | Canvas: ${canvasId}`,
      'a|b',
      'c',
      '1',
      '2',
    ]);
  });
});
