/**
 * @fileoverview Use the source tool's staging instructions for lost canvas data.
 * @module services/canvas/canvas-recovery
 */
import { McpError } from '@cyanheads/mcp-ts-core/errors';

/** Let each tool's declared recovery replace the framework's generic re-stage hint. */
export function rethrowWithCanvasRecovery(error: unknown): never {
  if (
    !(error instanceof McpError) ||
    (error.data?.reason !== 'canvas_not_found' && error.data?.reason !== 'missing_table')
  ) {
    throw error;
  }
  const { recovery: _generic, ...data } = error.data;
  throw new McpError(error.code, error.message, data, {
    cause: error,
    ...(error.literals && { literals: error.literals }),
  });
}
