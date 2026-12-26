/**
 * @fileoverview Tool: fema_dataframe_describe — describe staged FEMA tables on a DataCanvas.
 * @module mcp-server/tools/definitions/fema-dataframe-describe
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline as literal } from '@cyanheads/mcp-ts-core/utils';
import { renderJson, requiresJson } from '@/mcp-server/tools/literal-markdown.js';
import { getCanvas } from '@/services/canvas/canvas-accessor.js';
import { rethrowWithCanvasRecovery } from '@/services/canvas/canvas-recovery.js';

export const femaDataframeDescribe = tool('fema_dataframe_describe', {
  title: 'Describe FEMA DataCanvas Tables',
  description:
    'List tables and column schemas for staged OpenFEMA datasets, NFIP claims, PA projects, and housing records. ' +
    'Call this before fema_dataframe_query to discover the exact table name, column names, and DuckDB data types needed to write valid SQL. ' +
    'Compare each staged count with the source tool’s total before using it for a full-match aggregate.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    canvas_id: CanvasIdSchema.describe(
      'Canvas ID returned by fema_query_dataset, fema_search_nfip, fema_get_public_assistance, or fema_get_housing_assistance.',
    ),
  }),
  output: z.object({
    tables: z
      .array(
        z
          .object({
            name: z
              .string()
              .describe('Table or view name — use this exact string in SQL FROM clauses.'),
            kind: z
              .string()
              .describe(
                'Object type: "table" for a registered data table, "view" for a derived view.',
              ),
            row_count: z
              .number()
              .describe(
                'Total rows in this table — the full staged result set, not the inline preview count.',
              ),
            columns: z
              .array(
                z
                  .object({
                    name: z
                      .string()
                      .describe(
                        'Column name — use in SELECT, WHERE, GROUP BY, and ORDER BY clauses.',
                      ),
                    type: z
                      .string()
                      .describe('DuckDB SQL data type (e.g., VARCHAR, DOUBLE, INTEGER, BOOLEAN).'),
                    nullable: z
                      .boolean()
                      .optional()
                      .describe(
                        'True when the column can contain NULL values. Absent when nullability is unknown.',
                      ),
                  })
                  .describe('A single column in the table.'),
              )
              .describe('All columns in this table, in schema order.'),
          })
          .describe('A single registered table or view on the canvas.'),
      )
      .describe('All tables and views available on this canvas.'),
    canvas_id: z.string().describe('Canvas ID that was described — pass to fema_dataframe_query.'),
  }),
  errors: [
    {
      reason: 'canvas_not_found',
      thrownBy: 'service',
      code: JsonRpcErrorCode.NotFound,
      when: 'The canvas_id does not correspond to an active canvas session.',
      recovery:
        'Check the canvas_id or repeat the source call at offset 0 without canvas_id. For fema_query_dataset, pass stage: true. Use the new canvas_id.',
    },
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      retryable: false,
      when: 'DataCanvas is disabled on this deployment (CANVAS_PROVIDER_TYPE is not set to duckdb).',
      recovery:
        'DataCanvas is disabled on this deployment, so the fema_dataframe_* tools are unavailable. Page the matching records inline with the source tool. Self-hosted operators can enable it by setting CANVAS_PROVIDER_TYPE=duckdb.',
    },
  ],

  async handler(input, ctx) {
    const canvas = getCanvas();
    if (!canvas) {
      throw ctx.fail(
        'canvas_unavailable',
        'DataCanvas is not enabled. Set CANVAS_PROVIDER_TYPE=duckdb to use fema_dataframe_describe.',
        { ...ctx.recoveryFor('canvas_unavailable') },
      );
    }

    const instance = await canvas.acquire(input.canvas_id, ctx).catch(rethrowWithCanvasRecovery);
    const tableInfos = await instance.describe().catch(rethrowWithCanvasRecovery);

    ctx.log.info('DataCanvas describe complete', {
      canvasId: input.canvas_id,
      tableCount: tableInfos.length,
    });

    return {
      tables: tableInfos.map((t) => ({
        name: t.name,
        kind: t.kind,
        row_count: t.rowCount,
        columns: t.columns.map((c) => ({
          name: c.name,
          type: c.type,
          ...(c.nullable != null ? { nullable: c.nullable } : {}),
        })),
      })),
      canvas_id: input.canvas_id,
    };
  },

  format: (result) => {
    if (requiresJson(result)) return [{ type: 'text', text: renderJson(result) }];
    const lines: string[] = [];
    lines.push(`**Canvas:** ${literal(result.canvas_id)} | **${result.tables.length} table(s)**\n`);
    for (const t of result.tables) {
      lines.push(`## ${literal(t.name)} (${literal(t.kind)}, ${t.row_count} rows)`);
      lines.push(`| Column | Type | Nullable |`);
      lines.push(`| --- | --- | --- |`);
      for (const c of t.columns) {
        lines.push(`| ${literal(c.name)} | ${literal(c.type)} | ${c.nullable ?? 'unknown'} |`);
      }
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
