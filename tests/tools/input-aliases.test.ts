/**
 * @fileoverview Tool-boundary contract tests for declared `inputAliases` (#82).
 * @module tests/tools/input-aliases.test
 */
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { femaGetFloodZone } from '@/mcp-server/tools/definitions/fema-get-flood-zone.tool.js';
import { femaGetHousingAssistance } from '@/mcp-server/tools/definitions/fema-get-housing-assistance.tool.js';
import { femaQueryDataset } from '@/mcp-server/tools/definitions/fema-query-dataset.tool.js';
import { femaSearchDisasters } from '@/mcp-server/tools/definitions/fema-search-disasters.tool.js';
import { femaSearchNfip } from '@/mcp-server/tools/definitions/fema-search-nfip.tool.js';
import { initNfhlService } from '@/services/nfhl/nfhl-service.js';
import { initOpenFemaService } from '@/services/openfema/openfema-service.js';
import {
  CATALOG_URL,
  calledUrls,
  catalogResponse,
  endpoint,
  envelopeResponse,
  jsonResponse,
  routeFetch,
} from '../helpers/openfema-fixtures.js';

describe('declared inputAliases across tools (#82)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(
      routeFetch([
        [CATALOG_URL, () => catalogResponse()],
        [
          endpoint('FemaWebDeclarationAreas', 1),
          () =>
            envelopeResponse('FemaWebDeclarationAreas', [{ id: '1', stateCode: 'TX' }], 1, 'v1'),
        ],
        [
          endpoint('DisasterDeclarationsSummaries', 2),
          () =>
            envelopeResponse(
              'DisasterDeclarationsSummaries',
              [
                {
                  disasterNumber: 4332,
                  declarationTitle: 'HURRICANE HARVEY',
                  state: 'TX',
                  incidentType: 'Hurricane',
                  declarationType: 'DR',
                  declarationDate: '2017-08-25T00:00:00.000Z',
                  iaProgramDeclared: false,
                  ihProgramDeclared: true,
                  paProgramDeclared: true,
                  hmProgramDeclared: true,
                  designatedArea: 'Harris (County)',
                  fipsStateCode: '48',
                  fipsCountyCode: '201',
                },
              ],
              1,
              'v2',
            ),
        ],
        [
          endpoint('HousingAssistanceOwners', 2),
          () =>
            envelopeResponse(
              'HousingAssistanceOwners',
              [
                {
                  disasterNumber: 4332,
                  state: 'TX',
                  county: 'Harris County',
                  city: 'HOUSTON',
                  zipCode: '77084',
                  validRegistrations: 100,
                },
              ],
              1,
              'v2',
            ),
        ],
        [
          endpoint('HousingAssistanceRenters', 2),
          () => envelopeResponse('HousingAssistanceRenters', [], 0, 'v2'),
        ],
        [
          endpoint('NfipClaims', 3),
          () =>
            envelopeResponse(
              'NfipClaims',
              [
                {
                  state: 'TX',
                  countyCode: '48201',
                  reportedZipCode: '77002',
                  dateOfLoss: '2017-08-27T00:00:00.000Z',
                  yearOfLoss: 2017,
                  amountPaidOnBuildingClaim: 50000,
                },
              ],
              1,
              'v3',
            ),
        ],
        [
          'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/identify?',
          () =>
            jsonResponse(200, {
              results: [
                {
                  layerId: 28,
                  attributes: {
                    DFIRM_ID: '48201C',
                    FLD_ZONE: 'AE',
                    SFHA_TF: 'T',
                    STATIC_BFE: '-9999',
                    DEPTH: '-9999',
                    VELOCITY: '-9999',
                  },
                },
              ],
            }),
        ],
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    initOpenFemaService({} as unknown as AppConfig, {} as unknown as StorageService);
    initNfhlService({} as unknown as AppConfig);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('tools/list schema invariance', () => {
    it('advertises only canonical keys and omits declared aliases', () => {
      expect(Object.keys(femaQueryDataset.input.shape).sort()).toEqual([
        'canvas_id',
        'dataset',
        'filter',
        'limit',
        'offset',
        'orderby',
        'select',
        'stage',
      ]);
      expect(Object.keys(femaSearchDisasters.input.shape).sort()).toEqual([
        'county',
        'date_from',
        'date_to',
        'declaration_type',
        'incident_type',
        'limit',
        'offset',
        'state',
        'title',
      ]);
      expect(Object.keys(femaSearchNfip.input.shape).sort()).toEqual([
        'canvas_id',
        'county',
        'county_code',
        'flood_event',
        'limit',
        'offset',
        'state',
        'year_from',
        'year_to',
        'zip_code',
      ]);
      expect(Object.keys(femaGetHousingAssistance.input.shape).sort()).toEqual([
        'canvas_id',
        'county',
        'disaster_number',
        'limit',
        'offset',
        'state',
        'type',
        'zip_code',
      ]);
      expect(Object.keys(femaGetFloodZone.input.shape).sort()).toEqual([
        'address',
        'latitude',
        'longitude',
      ]);
    });
  });

  describe('alias resolution matches canonical targets', () => {
    it('fema_query_dataset maps top -> limit identically', async () => {
      const canonical = await runToolContract<AnyToolDefinition>(femaQueryDataset, {
        dataset: 'FemaWebDeclarationAreas',
        limit: 5,
      });
      const aliased = await runToolContract<AnyToolDefinition>(femaQueryDataset, {
        dataset: 'FemaWebDeclarationAreas',
        top: 5,
      });
      expect(aliased.isError).toBeUndefined();
      expect(aliased.structuredContent).toEqual(canonical.structuredContent);
      expect(aliased.content).toEqual(canonical.content);
      const dataUrls = calledUrls(fetchMock).filter((u) =>
        u.startsWith(endpoint('FemaWebDeclarationAreas', 1)),
      );
      expect(dataUrls).toHaveLength(2);
      expect(dataUrls[1]).toBe(dataUrls[0]);
    });

    it.each([
      [
        'declaration_date_from + declaration_date_to',
        { declaration_date_from: '2017-08-01', declaration_date_to: '2017-09-30' },
      ],
      ['start_date + end_date', { start_date: '2017-08-01', end_date: '2017-09-30' }],
      [
        'mixed declaration_date_from + end_date',
        { declaration_date_from: '2017-08-01', end_date: '2017-09-30' },
      ],
      [
        'mixed start_date + date_to (alias + canonical for the other bound)',
        { start_date: '2017-08-01', date_to: '2017-09-30' },
      ],
    ] as const)(
      'fema_search_disasters maps %s identically to date_from/date_to',
      async (_, dates) => {
        const canonical = await runToolContract<AnyToolDefinition>(femaSearchDisasters, {
          state: 'TX',
          date_from: '2017-08-01',
          date_to: '2017-09-30',
          limit: 1,
        });
        const aliased = await runToolContract<AnyToolDefinition>(femaSearchDisasters, {
          state: 'TX',
          ...dates,
          limit: 1,
        });
        expect(aliased.isError).toBeUndefined();
        expect(aliased.structuredContent).toEqual(canonical.structuredContent);
        expect(aliased.content).toEqual(canonical.content);
        const urls = calledUrls(fetchMock);
        expect(urls).toHaveLength(2);
        expect(urls[1]).toBe(urls[0]);
      },
    );

    it('fema_search_disasters preserves validation on aliased reversed date range', async () => {
      const result = await runToolContract<AnyToolDefinition>(femaSearchDisasters, {
        state: 'TX',
        start_date: '2024-12-31',
        end_date: '2024-01-01',
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_range' } },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('fema_search_nfip maps zip -> zip_code identically', async () => {
      const canonical = await runToolContract<AnyToolDefinition>(femaSearchNfip, {
        state: 'TX',
        zip_code: '77002',
        limit: 1,
      });
      const aliased = await runToolContract<AnyToolDefinition>(femaSearchNfip, {
        state: 'TX',
        zip: '77002',
        limit: 1,
      });
      expect(aliased.isError).toBeUndefined();
      expect(aliased.structuredContent).toEqual(canonical.structuredContent);
      expect(aliased.content).toEqual(canonical.content);
      const urls = calledUrls(fetchMock);
      expect(urls).toHaveLength(2);
      expect(urls[1]).toBe(urls[0]);
    });

    it('fema_search_nfip preserves 5-digit validation on zip alias', async () => {
      const result = await runToolContract<AnyToolDefinition>(femaSearchNfip, {
        state: 'TX',
        zip: '7700',
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      });
      expect(JSON.stringify(result.content)).toContain('5 digits');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('fema_get_housing_assistance maps zip -> zip_code identically', async () => {
      const canonical = await runToolContract<AnyToolDefinition>(femaGetHousingAssistance, {
        disaster_number: 4332,
        zip_code: '77084',
        limit: 1,
      });
      const aliased = await runToolContract<AnyToolDefinition>(femaGetHousingAssistance, {
        disaster_number: 4332,
        zip: '77084',
        limit: 1,
      });
      expect(aliased.isError).toBeUndefined();
      expect(aliased.structuredContent).toEqual(canonical.structuredContent);
      expect(aliased.content).toEqual(canonical.content);
      const ownerUrls = calledUrls(fetchMock).filter((u) =>
        u.startsWith(endpoint('HousingAssistanceOwners', 2)),
      );
      expect(ownerUrls).toHaveLength(2);
      expect(ownerUrls[1]).toBe(ownerUrls[0]);
    });

    it('fema_get_housing_assistance preserves 5-digit validation on zip alias', async () => {
      const result = await runToolContract<AnyToolDefinition>(femaGetHousingAssistance, {
        disaster_number: 4332,
        zip: '77084-1234',
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      });
      expect(JSON.stringify(result.content)).toContain('5 digits');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['lat + lon', { lat: 29.68, lon: -95.47 }],
      ['lat + lng', { lat: 29.68, lng: -95.47 }],
      ['mixed lat + longitude', { lat: 29.68, longitude: -95.47 }],
      ['mixed latitude + lng', { latitude: 29.68, lng: -95.47 }],
    ] as const)(
      'fema_get_flood_zone maps %s identically to latitude/longitude',
      async (_, coords) => {
        const canonical = await runToolContract<AnyToolDefinition>(femaGetFloodZone, {
          latitude: 29.68,
          longitude: -95.47,
        });
        const aliased = await runToolContract<AnyToolDefinition>(femaGetFloodZone, coords);
        expect(aliased.isError).toBeUndefined();
        expect(aliased.structuredContent).toEqual(canonical.structuredContent);
        expect(aliased.content).toEqual(canonical.content);
        const urls = calledUrls(fetchMock);
        expect(urls).toHaveLength(2);
        expect(urls[1]).toBe(urls[0]);
      },
    );
  });

  describe('alias conflicts and exact-match boundaries', () => {
    it.each([
      [
        'fema_query_dataset top + limit',
        femaQueryDataset,
        { dataset: 'FemaWebDeclarationAreas', top: 1, limit: 2 },
        'top is an alias of limit',
      ],
      [
        'fema_search_disasters start_date + date_from',
        femaSearchDisasters,
        { state: 'TX', start_date: '2024-01-01', date_from: '2024-01-02' },
        'start_date is an alias of date_from',
      ],
      [
        'fema_search_disasters declaration_date_from + start_date',
        femaSearchDisasters,
        { state: 'TX', declaration_date_from: '2024-01-01', start_date: '2024-01-02' },
        'declaration_date_from and start_date are aliases of date_from',
      ],
      [
        'fema_search_disasters declaration_date_to + end_date',
        femaSearchDisasters,
        { state: 'TX', declaration_date_to: '2024-12-31', end_date: '2024-12-30' },
        'declaration_date_to and end_date are aliases of date_to',
      ],
      [
        'fema_search_nfip zip + zip_code',
        femaSearchNfip,
        { state: 'TX', zip: '77002', zip_code: '77003' },
        'zip is an alias of zip_code',
      ],
      [
        'fema_get_housing_assistance zip + zip_code',
        femaGetHousingAssistance,
        { disaster_number: 4332, zip: '77084', zip_code: '77002' },
        'zip is an alias of zip_code',
      ],
      [
        'fema_get_flood_zone lat + latitude',
        femaGetFloodZone,
        { lat: 29.68, latitude: 29.69, longitude: -95.47 },
        'lat is an alias of latitude',
      ],
      [
        'fema_get_flood_zone lon + lng',
        femaGetFloodZone,
        { latitude: 29.68, lon: -95.47, lng: -95.48 },
        'lon and lng are aliases of longitude',
      ],
    ] as const)(
      'rejects conflict on %s with recovery hint on both surfaces',
      async (_, def, args, hint) => {
        const result = await runToolContract<AnyToolDefinition>(def, args);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.InvalidParams,
            data: {
              reason: 'invalid_arguments',
              recovery: { hint: expect.stringContaining(hint) },
            },
          },
        });
        expect(JSON.stringify(result.content)).toContain(hint);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        'fema_query_dataset TOP (case variant)',
        femaQueryDataset,
        { dataset: 'FemaWebDeclarationAreas', TOP: 1 },
        { dataset: 'FemaWebDeclarationAreas', limit: 1 },
      ],
      [
        'fema_search_disasters startDate (camelCase of alias)',
        femaSearchDisasters,
        { state: 'TX', startDate: '2017-08-01', limit: 1 },
        { state: 'TX', date_from: '2017-08-01', limit: 1 },
      ],
      [
        'fema_search_nfip Zip (case variant)',
        femaSearchNfip,
        { state: 'TX', Zip: '77002', limit: 1 },
        { state: 'TX', zip_code: '77002', limit: 1 },
      ],
      [
        'fema_get_housing_assistance Zip (case variant)',
        femaGetHousingAssistance,
        { disaster_number: 4332, Zip: '77084', limit: 1 },
        { disaster_number: 4332, zip_code: '77084', limit: 1 },
      ],
      [
        'fema_get_flood_zone Lat + LNG (case variants)',
        femaGetFloodZone,
        { Lat: 29.68, LNG: -95.47 },
        { latitude: 29.68, longitude: -95.47 },
      ],
    ] as const)(
      'repairs case/separator variant of declared alias identically: %s',
      async (_, def, aliasedArgs, canonicalArgs) => {
        const canonical = await runToolContract<AnyToolDefinition>(def, canonicalArgs);
        const aliased = await runToolContract<AnyToolDefinition>(def, aliasedArgs);
        expect(aliased.isError).toBeUndefined();
        expect(aliased.structuredContent).toEqual(canonical.structuredContent);
        expect(aliased.content).toEqual(canonical.content);
      },
    );

    it.each([
      ['fema_search_nfip unknown key', femaSearchNfip, { state: 'TX', bogus_key: '1' }],
      ['fema_search_disasters top (non-OData tool)', femaSearchDisasters, { state: 'TX', top: 1 }],
    ] as const)('rejects unrelated key: %s', async (_, def, args) => {
      const result = await runToolContract<AnyToolDefinition>(def, args);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
