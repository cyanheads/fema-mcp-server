/**
 * @fileoverview Tool: fema_get_flood_zone — look up the FEMA NFHL mapped flood zone for a US
 * street address or WGS84 coordinate pair.
 * @module mcp-server/tools/definitions/fema-get-flood-zone
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline as literal } from '@cyanheads/mcp-ts-core/utils';
import { renderJson, renderNotice, requiresJson } from '@/mcp-server/tools/literal-markdown.js';
import { type FloodZoneResult, getNfhlService } from '@/services/nfhl/nfhl-service.js';

const UNMAPPED_NOTICE =
  'This location is not digitally mapped in the FEMA National Flood Hazard Layer (NFHL). Unmapped status does not mean zero flood risk — check with the local floodplain administrator or the FEMA Map Service Center for paper FIRM maps or pending studies.';

const ADDRESS_INTERPOLATION_NOTICE =
  'U.S. Census Geocoder interpolates street addresses along road segments, so parcel-level or building-footprint accuracy can differ near flood zone boundaries; pass exact WGS84 latitude and longitude when precision matters.';

export const femaGetFloodZone = tool('fema_get_flood_zone', {
  title: 'Get FEMA Flood Zone',
  description:
    'Look up the mapped FEMA National Flood Hazard Layer (NFHL) flood hazard zone, Special Flood Hazard Area (SFHA) status, base flood elevation, flood depth, velocity, effective FIRM panel, active LOMR map revisions, and NFIP community for a US street address or WGS84 coordinate pair. Provide either address (1–100 characters, geocoded via the U.S. Census Geocoder) or both latitude and longitude (aliases: lat, lon, lng), not both. Returns mapped: false when no digital NFHL flood zone layer covers the point (not a guarantee of zero flood risk). The returned community_id chains to OpenFEMA NfipCommunityStatusBook (communityIdNumber) via fema_query_dataset.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    address: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        'US street address to geocode via the U.S. Census Geocoder (1–100 characters, e.g., "1000 Estero Blvd, Fort Myers Beach, FL 33931"). Mutually exclusive with latitude and longitude.',
      ),
    latitude: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe(
        'WGS84 latitude in decimal degrees (-90 to 90). Requires longitude; mutually exclusive with address.',
      ),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe(
        'WGS84 longitude in decimal degrees (-180 to 180). Requires latitude; mutually exclusive with address.',
      ),
  }),
  inputAliases: {
    lat: 'latitude',
    lon: 'longitude',
    lng: 'longitude',
  },
  output: z.object({
    mapped: z
      .boolean()
      .describe(
        'True when the point intersects a digitally mapped FEMA NFHL flood hazard zone polygon (Layer 28). False means not digitally mapped, not zero flood risk.',
      ),
    coordinates: z
      .object({
        latitude: z.number().describe('WGS84 latitude in decimal degrees queried against NFHL.'),
        longitude: z.number().describe('WGS84 longitude in decimal degrees queried against NFHL.'),
      })
      .describe(
        'WGS84 coordinates queried against FEMA NFHL (caller-supplied or Census-geocoded).',
      ),
    matched_address: z
      .string()
      .optional()
      .describe(
        'Standardized street address returned by the U.S. Census Geocoder. Present only on address lookups.',
      ),
    flood_zone: z
      .string()
      .optional()
      .describe(
        'FEMA flood hazard zone code from NFHL Layer 28 (e.g., AE, VE, AO, AH, A, X, D). Omitted when mapped is false.',
      ),
    zone_subtype: z
      .string()
      .optional()
      .describe(
        'FEMA flood zone subtype from Layer 28 (e.g., FLOODWAY, COASTAL FLOODPLAIN, 0.2 PCT ANNUAL CHANCE FLOOD HAZARD, AREA OF MINIMAL FLOOD HAZARD). Omitted when absent or sentinel.',
      ),
    in_sfha: z
      .boolean()
      .optional()
      .describe(
        'True when inside a Special Flood Hazard Area (1% annual chance floodplain, SFHA_TF = T), false when outside (SFHA_TF = F). Omitted when unmapped or unreported.',
      ),
    static_bfe: z
      .number()
      .optional()
      .describe(
        'Static Base Flood Elevation from Layer 28 (STATIC_BFE). Negative elevations below sea level are preserved; sentinel -9999 is omitted.',
      ),
    vertical_datum: z
      .string()
      .optional()
      .describe(
        'Vertical datum for static_bfe (e.g., NAVD88, NGVD29). Omitted when static_bfe is absent or datum is sentinel.',
      ),
    depth: z
      .number()
      .optional()
      .describe(
        'Shallow flooding depth from Layer 28 (DEPTH, typically Zone AO). Sentinel -9999 is omitted.',
      ),
    length_unit: z
      .string()
      .optional()
      .describe(
        'Unit of measurement for static_bfe and/or depth (e.g., Feet). Omitted when both static_bfe and depth are absent.',
      ),
    velocity: z
      .number()
      .optional()
      .describe(
        'Floodwater velocity from Layer 28 (VELOCITY, typically high-velocity Zone AO). Sentinel -9999 is omitted.',
      ),
    velocity_unit: z
      .string()
      .optional()
      .describe(
        'Unit of measurement for velocity from Layer 28 (VEL_UNIT). Omitted when velocity is absent.',
      ),
    firm_panel: z
      .string()
      .optional()
      .describe(
        'Effective Flood Insurance Rate Map (FIRM) panel identifier from Layer 3 (FIRM_PAN). Omitted when unmapped or absent.',
      ),
    panel_effective_date: z
      .string()
      .optional()
      .describe(
        'Effective date of the FIRM panel normalized to YYYY-MM-DD (Layer 3 EFF_DATE). Omitted when unmapped or absent.',
      ),
    map_revisions: z
      .array(
        z
          .object({
            case_number: z.string().describe('FEMA LOMR case number (Layer 1 CASE_NO).'),
            effective_date: z
              .string()
              .optional()
              .describe('Effective date of the LOMR normalized to YYYY-MM-DD.'),
            status: z
              .string()
              .optional()
              .describe('Active LOMR status (Effective or Revalidated).'),
          })
          .describe('An active Letter of Map Revision (LOMR) affecting this point.'),
      )
      .optional()
      .describe(
        'Active Letters of Map Revision (Layer 1 Effective or Revalidated LOMRs) matching the DFIRM study. Omitted when none apply.',
      ),
    community_id: z
      .string()
      .optional()
      .describe(
        'NFIP Community Identification Number from Layer 22 (CID, typically 6 digits; federal/tribal codes such as 04FED are absent from NfipCommunityStatusBook). Chains to OpenFEMA NfipCommunityStatusBook (communityIdNumber) for participating communities. Omitted when unmapped or absent.',
      ),
    community_name: z
      .string()
      .optional()
      .describe(
        'NFIP community or jurisdiction name from Layer 22 (POL_NAME1/POL_NAME2). Omitted when unmapped or absent.',
      ),
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Caveats when the point is not digitally mapped in NFHL and/or when geocoded via Census street-range interpolation.',
      ),
  },
  enrichmentTrailer: {
    notice: { render: renderNotice },
  },
  errors: [
    {
      reason: 'missing_location',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither address nor a complete latitude/longitude pair was provided.',
      recovery:
        'Provide either a US street address (1–100 characters) or both latitude and longitude in decimal degrees.',
    },
    {
      reason: 'conflicting_location',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both address and coordinate parameters (latitude or longitude) were provided.',
      recovery:
        'Provide either address or a latitude/longitude pair, not both in the same request.',
    },
    {
      reason: 'address_not_found',
      thrownBy: 'service',
      code: JsonRpcErrorCode.NotFound,
      when: 'The U.S. Census Geocoder found no matching street address (for example, a PO Box or unrecognized address).',
      recovery:
        'Verify the street number, street name, city, state, and ZIP code, or pass WGS84 latitude and longitude directly.',
    },
    {
      reason: 'ambiguous_address',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The U.S. Census Geocoder returned multiple distinct address matches.',
      recovery:
        'Re-run with one of the candidate addresses listed above (including directional, city, state, and ZIP) or pass exact latitude and longitude.',
    },
    {
      reason: 'retry_deadline_exceeded',
      thrownBy: 'service',
      code: JsonRpcErrorCode.Timeout,
      when: 'The U.S. Census Geocoder or FEMA NFHL lookup did not finish within the configured timeout budget.',
      recovery:
        'Retry the lookup shortly, or pass latitude and longitude directly to skip the geocoding request.',
      retryable: true,
    },
  ],

  async handler(input, ctx) {
    const { latitude, longitude } = input;
    const trimmedAddress = input.address?.trim();
    const hasAddress = trimmedAddress !== undefined && trimmedAddress.length > 0;
    const hasAnyCoord = latitude !== undefined || longitude !== undefined;

    if (hasAddress && hasAnyCoord) {
      throw ctx.fail(
        'conflicting_location',
        'Provide either address or latitude/longitude, not both.',
      );
    }

    let result: FloodZoneResult;
    if (hasAddress) {
      result = await getNfhlService().lookupFloodZone({ address: trimmedAddress }, ctx);
    } else if (latitude !== undefined && longitude !== undefined) {
      result = await getNfhlService().lookupFloodZone({ latitude, longitude }, ctx);
    } else {
      const detail = hasAnyCoord
        ? 'Both latitude and longitude are required when querying by coordinates.'
        : 'Provide either a US street address or both latitude and longitude.';
      throw ctx.fail('missing_location', detail);
    }

    const notices: string[] = [];
    if (!result.mapped) {
      notices.push(UNMAPPED_NOTICE);
    }
    if (hasAddress) {
      notices.push(ADDRESS_INTERPOLATION_NOTICE);
    }
    if (notices.length > 0) {
      ctx.enrich.notice(notices.join(' '));
    }

    ctx.log.info('Flood zone lookup complete', {
      mode: hasAddress ? 'address' : 'coordinates',
      mapped: result.mapped,
      floodZone: result.flood_zone,
    });

    return result;
  },

  format: (result) => {
    if (requiresJson(result)) return [{ type: 'text', text: renderJson(result) }];
    const lines: string[] = [];
    if (result.flood_zone !== undefined) {
      lines.push(
        `# Flood Zone ${literal(result.flood_zone)}${result.zone_subtype !== undefined ? ` — ${literal(result.zone_subtype)}` : ''}`,
      );
    } else {
      lines.push('# Flood Zone Lookup — Not Digitally Mapped');
      if (result.zone_subtype !== undefined) {
        lines.push(`**Zone Subtype:** ${literal(result.zone_subtype)}`);
      }
    }

    const statusParts = [`**Mapped:** ${result.mapped}`];
    if (result.in_sfha !== undefined) {
      statusParts.push(`**In SFHA:** ${result.in_sfha}`);
    }
    lines.push(statusParts.join(' | '));
    lines.push(`**Coordinates:** ${result.coordinates.latitude}, ${result.coordinates.longitude}`);

    if (result.matched_address !== undefined) {
      lines.push(`**Matched Address:** ${literal(result.matched_address)}`);
    }

    if (result.static_bfe !== undefined) {
      lines.push(
        `**Static BFE:** ${result.static_bfe}${result.length_unit !== undefined ? ` ${literal(result.length_unit)}` : ''}${result.vertical_datum !== undefined ? ` (${literal(result.vertical_datum)})` : ''}`,
      );
    } else if (result.vertical_datum !== undefined) {
      lines.push(`**Vertical Datum:** ${literal(result.vertical_datum)}`);
    }

    if (result.depth !== undefined) {
      lines.push(
        `**Flood Depth:** ${result.depth}${result.length_unit !== undefined ? ` ${literal(result.length_unit)}` : ''}`,
      );
    }
    if (
      result.length_unit !== undefined &&
      result.static_bfe === undefined &&
      result.depth === undefined
    ) {
      lines.push(`**Length Unit:** ${literal(result.length_unit)}`);
    }

    if (result.velocity !== undefined) {
      lines.push(
        `**Velocity:** ${result.velocity}${result.velocity_unit !== undefined ? ` ${literal(result.velocity_unit)}` : ''}`,
      );
    } else if (result.velocity_unit !== undefined) {
      lines.push(`**Velocity Unit:** ${literal(result.velocity_unit)}`);
    }

    if (result.firm_panel !== undefined && result.panel_effective_date !== undefined) {
      lines.push(
        `**FIRM Panel:** ${literal(result.firm_panel)} (effective ${literal(result.panel_effective_date)})`,
      );
    } else if (result.firm_panel !== undefined) {
      lines.push(`**FIRM Panel:** ${literal(result.firm_panel)}`);
    } else if (result.panel_effective_date !== undefined) {
      lines.push(`**Panel Effective Date:** ${literal(result.panel_effective_date)}`);
    }

    if (result.community_name !== undefined && result.community_id !== undefined) {
      lines.push(
        `**NFIP Community:** ${literal(result.community_name)} (CID ${literal(result.community_id)})`,
      );
    } else if (result.community_name !== undefined) {
      lines.push(`**NFIP Community:** ${literal(result.community_name)}`);
    } else if (result.community_id !== undefined) {
      lines.push(`**NFIP Community ID:** ${literal(result.community_id)}`);
    }

    if (result.map_revisions && result.map_revisions.length > 0) {
      lines.push('', '## Active Map Revisions (LOMRs)');
      for (const revision of result.map_revisions) {
        const statusPart = revision.status !== undefined ? ` — ${literal(revision.status)}` : '';
        const datePart =
          revision.effective_date !== undefined
            ? ` (effective ${literal(revision.effective_date)})`
            : '';
        lines.push(`- ${literal(revision.case_number)}${statusPart}${datePart}`);
      }
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
