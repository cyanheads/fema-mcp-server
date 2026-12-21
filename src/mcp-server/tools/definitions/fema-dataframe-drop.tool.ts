/**
 * @fileoverview Tool: fema_dataframe_drop — remove a table or view from a FEMA DataCanvas.
 * @module mcp-server/tools/definitions/fema-dataframe-drop
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { canvasDropEnabled } from '@/config/server-config.js';
import { renderJson, renderLiteral, requiresJson } from '@/mcp-server/tools/literal-markdown.js';
import { getCanvas } from '@/services/canvas/canvas-accessor.js';

const femaDataframeDropDefinition = tool('fema_dataframe_drop', {
  title: 'Drop FEMA DataCanvas Table',
  description:
    'Permanently remove one table or view from a FEMA DataCanvas. ' +
    'This only deletes staged analytical data; it never changes FEMA source data. ' +
    'Call fema_dataframe_describe first to get the exact table or view name.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  input: z.object({
    canvas_id: CanvasIdSchema.describe(
      'Canvas ID returned by fema_query_dataset, fema_search_nfip, fema_get_public_assistance, or fema_get_housing_assistance.',
    ),
    table_name: z
      .string()
      .describe('Exact table or view name returned by fema_dataframe_describe.'),
  }),
  output: z.object({
    canvas_id: z.string().describe('Canvas ID from which the table or view was removed.'),
    table_name: z.string().describe('Requested table or view name.'),
    dropped: z
      .boolean()
      .describe('True when the table or view existed and was removed; false when it was absent.'),
  }),
  errors: [
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The canvas_id does not correspond to an active canvas session.',
      recovery:
        'The canvas has expired or never existed, so nothing is left to drop; no further action is needed.',
    },
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      retryable: false,
      when: 'DataCanvas is disabled on this deployment (CANVAS_PROVIDER_TYPE is not set to duckdb).',
      recovery:
        'DataCanvas is disabled on this deployment. Self-hosted operators can enable it by setting CANVAS_PROVIDER_TYPE=duckdb.',
    },
  ],

  async handler(input, ctx) {
    const canvas = getCanvas();
    if (!canvas) {
      throw ctx.fail(
        'canvas_unavailable',
        'DataCanvas is not enabled. Set CANVAS_PROVIDER_TYPE=duckdb to use fema_dataframe_drop.',
        { ...ctx.recoveryFor('canvas_unavailable') },
      );
    }

    const instance = await canvas.acquire(input.canvas_id, ctx).catch((error: unknown) => {
      if (error instanceof McpError && error.data?.reason === 'canvas_not_found') {
        throw ctx.fail(
          'canvas_not_found',
          `Canvas ${input.canvas_id} is not active.`,
          ctx.recoveryFor('canvas_not_found'),
          { cause: error },
        );
      }
      throw error;
    });
    const dropped = await instance.drop(input.table_name);

    ctx.log.info('DataCanvas table drop complete', {
      canvasId: input.canvas_id,
      tableName: input.table_name,
      dropped,
    });

    return {
      canvas_id: input.canvas_id,
      table_name: input.table_name,
      dropped,
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: requiresJson(result)
        ? renderJson(result)
        : result.dropped
          ? `Dropped ${renderLiteral(result.table_name)} from canvas ${renderLiteral(result.canvas_id)}.`
          : `No table or view named ${renderLiteral(result.table_name)} exists on canvas ${renderLiteral(result.canvas_id)}.`,
    },
  ],
});

export const femaDataframeDrop = canvasDropEnabled()
  ? femaDataframeDropDefinition
  : disabledTool(femaDataframeDropDefinition, {
      reason: 'DataCanvas deletion is disabled in this deployment.',
      hint: 'FEMA_ENABLE_CANVAS_DROP=true',
    });
