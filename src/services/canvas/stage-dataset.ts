/**
 * @fileoverview Stage a generic OpenFEMA match with a schema inferred across all its pages.
 * @module services/canvas/stage-dataset
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import type {
  CanvasInstance,
  ColumnSchema,
  ColumnType,
  DataCanvas,
} from '@cyanheads/mcp-ts-core/canvas';
import {
  JsonRpcErrorCode,
  McpError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { getOpenFemaService } from '@/services/openfema/openfema-service.js';

const MAX_ROWS = 50_000;
const PAGE_SIZE = 5_000;

type Row = Record<string, unknown>;
const pageSchema = z.array(z.record(z.string(), z.unknown()));

/** Nulls carry no type evidence. A heterogeneous column must also hold text verbatim. */
function inspect(
  row: Row,
  columns: Map<string, ColumnType | undefined>,
  projection: Set<string> | undefined,
) {
  for (const [name, value] of Object.entries(row)) {
    if (projection && !projection.has(name)) continue;
    const prior = columns.get(name);
    const type =
      value === null
        ? prior
        : typeof value === 'number'
          ? 'DOUBLE'
          : typeof value === 'boolean'
            ? 'BOOLEAN'
            : 'VARCHAR';
    columns.set(name, prior && prior !== type ? 'VARCHAR' : type);
  }
}

async function* replay(pages: (Row[] | string)[], schema: ColumnSchema[], signal: AbortSignal) {
  for (const page of pages) {
    const rows =
      typeof page === 'string'
        ? pageSchema.parse(JSON.parse(await readFile(page, { encoding: 'utf8', signal })))
        : page;
    for (const row of rows) {
      signal.throwIfAborted();
      const record: Row = Object.create(null);
      for (const { name, type } of schema) {
        const value = Object.hasOwn(row, name) ? row[name] : null;
        record[name] =
          type === 'VARCHAR' && value !== null && typeof value !== 'string'
            ? JSON.stringify(value)
            : value;
      }
      yield record;
    }
  }
}

interface Match {
  count: number;
  dataset: string;
  deadlineAt: number;
  filter?: string;
  firstRows: Row[];
  orderby?: string;
  select?: string;
  signal: AbortSignal;
}

/** Only a multi-request drain needs a unique tiebreaker. Ordering a short
 * match on id can cost more than fetching all of it. */
async function register(instance: CanvasInstance, match: Match, target: number, ctx: Context) {
  const { dataset, count, firstRows, deadlineAt, signal, ...request } = match;
  const paged = target > PAGE_SIZE;
  const projection = request.select
    ? new Set(request.select.split(',').map((name) => name.trim()))
    : undefined;
  if (paged) {
    if (projection && !projection.has('id')) request.select = `${request.select},id`;
    const ordered = request.orderby
      ?.split(',')
      .some((term) => term.trim().split(/\s+/, 1)[0] === 'id');
    if (!ordered) request.orderby = request.orderby ? `${request.orderby},id` : 'id';
  }

  let directory: string | undefined;
  try {
    signal.throwIfAborted();
    const seen = new Set<string>();
    const columns = new Map<string, ColumnType | undefined>();
    const pages: (Row[] | string)[] = [];
    for (let skip = 0; skip < target; skip += PAGE_SIZE) {
      // Keep the same spacing between large reads as the NFIP drain.
      if (skip) await delay(500, undefined, { signal });
      const deadlineMs = deadlineAt - Date.now();
      if (deadlineMs <= 0) throw timeout('Dataset staging deadline elapsed.');
      const top = Math.min(PAGE_SIZE, target - skip);
      const page =
        !paged && firstRows.length === count
          ? { rows: firstRows, count }
          : await getOpenFemaService().fetchDataset<Row>(dataset, { ...request, skip, top }, ctx, {
              deadlineMs,
            });
      signal.throwIfAborted();
      if (page.count !== count || page.rows.length !== top) {
        throw serviceUnavailable('OpenFEMA changed the match or returned a short page.', {
          reason: 'dataset_page_changed',
        });
      }
      for (const row of page.rows) {
        if (paged) {
          const id = row.id;
          if (
            !(
              (typeof id === 'string' && id.trim()) ||
              (typeof id === 'number' && Number.isSafeInteger(id))
            ) ||
            seen.has(String(id))
          ) {
            throw serviceUnavailable('OpenFEMA did not return distinct record IDs.', {
              reason: 'dataset_id_unavailable',
            });
          }
          seen.add(String(id));
        }
        inspect(row, columns, projection);
      }
      if (!paged) pages.push(page.rows);
      else {
        // A late value can change a column's type. Replay one private page at a time
        // rather than holding up to 50,000 arbitrarily wide records in memory.
        directory ??= await mkdtemp(join(tmpdir(), 'fema-pages-'));
        const path = join(directory, String(skip));
        await writeFile(path, JSON.stringify(page.rows), { signal, mode: 0o600 });
        pages.push(path);
      }
    }

    const schema: ColumnSchema[] = Array.from(columns, ([name, type]) => ({
      name,
      type: type ?? 'VARCHAR',
      nullable: true,
    }));
    if (
      !schema.length ||
      (projection && projection.size !== schema.length) ||
      new Set(schema.map((c) => c.name.toLowerCase())).size !== schema.length
    ) {
      throw serviceUnavailable('The selected fields cannot form distinct columns.', {
        reason: 'dataset_columns',
      });
    }
    return await instance.registerTable(
      `dataset_${crypto.randomUUID().replaceAll('-', '')}`,
      replay(pages, schema, signal),
      { schema, signal },
    );
  } finally {
    if (directory)
      await rm(directory, { recursive: true, force: true }).catch(() =>
        ctx.log.warning('Could not remove temporary dataset pages.'),
      );
  }
}

/** Stage one filtered match without changing the inline page or prior tables. */
export async function stageDataset(
  canvas: DataCanvas,
  canvasId: string | undefined,
  match: Match,
  ctx: Context,
) {
  const { dataset, count, signal } = match;
  const target = Math.min(count, MAX_ROWS);
  let instance: CanvasInstance | undefined;
  let registered: string | undefined;
  try {
    instance = await canvas.acquire(canvasId, ctx, { signal });
    const handle = await register(instance, match, target, ctx);
    registered = handle.tableName;
    signal.throwIfAborted();
    if (handle.rowCount !== target) throw serviceUnavailable('Incomplete canvas registration.');
    return {
      binding: {
        canvas_id: instance.canvasId,
        canvas_tables: [
          {
            dataset,
            table_name: registered,
            staged_count: handle.rowCount,
            truncated: count > target,
          },
        ],
      },
      notice:
        'Use fema_dataframe_describe to inspect the staged columns and fema_dataframe_query to run SQL with the returned canvas_id.',
    };
  } catch (error) {
    let incomplete = false;
    if (instance) {
      try {
        if (instance.isNew) await canvas.drop(instance.canvasId, ctx);
        else if (registered) await instance.drop(registered);
      } catch {
        incomplete = true;
        ctx.log.warning('Failed to roll back dataset staging.');
      }
    }
    ctx.signal.throwIfAborted();
    const reason = error instanceof McpError ? error.data?.reason : undefined;
    if (reason === 'canvas_not_found' || reason === 'canvas_id_malformed') throw error;
    if (
      !signal.aborted &&
      ((error instanceof Error && error.name === 'AbortError') ||
        (error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled))
    )
      throw error;
    if (
      !(error instanceof McpError) &&
      !signal.aborted &&
      !(error instanceof Error && 'code' in error)
    )
      throw error;
    const why =
      signal.aborted || (error instanceof McpError && error.code === JsonRpcErrorCode.Timeout)
        ? 'the staging deadline elapsed'
        : reason === 'dataset_page_changed'
          ? 'the count changed or a page was incomplete'
          : reason === 'dataset_id_unavailable' ||
              (target > PAGE_SIZE && (reason === 'invalid_orderby' || reason === 'invalid_select'))
            ? 'safe paging requires a unique, sortable id'
            : reason === 'dataset_columns'
              ? 'selected columns were missing or had conflicting names'
              : 'an OpenFEMA read or canvas operation failed';
    return {
      binding: undefined,
      notice: `Canvas staging was unavailable because ${why}. Continue with next_offset.${incomplete ? ' Some staged data may remain after cleanup failed.' : ''}`,
    };
  }
}
