/**
 * @fileoverview Tests for fema_get_disaster tool.
 * @module tests/tools/fema-get-disaster.tool.test
 */

import {
  internalError,
  JsonRpcErrorCode,
  McpError,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { femaGetDisaster } from '@/mcp-server/tools/definitions/fema-get-disaster.tool.js';
import { getDrcService, initDrcService, resetDrcService } from '@/services/drc/drc-service.js';
import { jsonFallback, renderedText } from '../helpers/rendered-markdown.js';

let drcFetchMock: Mock;

function drcJsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json;charset=UTF-8', ...headers },
  });
}

beforeEach(() => {
  drcFetchMock = vi.fn().mockResolvedValue(drcJsonResponse({ features: [] }));
  vi.stubGlobal('fetch', drcFetchMock);
  initDrcService();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetDrcService();
});

vi.mock('@/services/openfema/openfema-service.js', () => {
  let _mockSvc: Record<string, unknown>;
  return {
    getOpenFemaService: () => _mockSvc,
    initOpenFemaService: () => {},
    __setMock: (svc: Record<string, unknown>) => {
      _mockSvc = { fetchDisasterFunding: vi.fn().mockResolvedValue({}), ...svc };
    },
  };
});

async function setMock(impl: Record<string, unknown>) {
  const mod = await import('@/services/openfema/openfema-service.js');
  (mod as unknown as { __setMock: (s: Record<string, unknown>) => void }).__setMock(impl);
}

function makeAreaRow(overrides: Record<string, unknown> = {}) {
  return {
    disasterNumber: 4781,
    declarationTitle: 'HURRICANE HELENE',
    state: 'TX',
    stateName: 'Texas',
    incidentType: 'Hurricane',
    declarationType: 'DR',
    declarationDate: '2024-09-27T00:00:00.000Z',
    incidentBeginDate: '2024-09-26T00:00:00.000Z',
    incidentEndDate: '2024-09-28T00:00:00.000Z',
    ihProgramDeclared: true,
    paProgramDeclared: true,
    hmProgramDeclared: false,
    designatedArea: 'Harris County',
    fipsStateCode: '48',
    fipsCountyCode: '201',
    ...overrides,
  };
}

describe('femaGetDisaster', () => {
  it('returns exact amounts, zero, and null funding on both surfaces', async () => {
    await setMock({
      fetchDisasters: vi
        .fn()
        .mockResolvedValue({ rows: [makeAreaRow({ disasterNumber: 4332 })], count: 1 }),
      fetchDisasterFunding: vi.fn().mockResolvedValue({
        totalNumberIaApproved: 373085,
        totalAmountIhpApproved: 1656932722.84,
        totalAmountHaApproved: 1243287192.54,
        totalAmountOnaApproved: 413645530.3,
        totalObligatedAmountPa: 2998518794.48,
        totalObligatedAmountCatAb: 1293208363.94,
        totalObligatedAmountCatC2g: 1442148828.27,
        totalObligatedAmountHmgp: 0,
        iaLoadDate: '2026-11-21T00:00:00.000Z',
        paLoadDate: null,
      }),
    });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4332 });
    expect(result.structuredContent).toMatchObject({
      funding: {
        ia_approved_registrations: 373085,
        ihp_approved: 1656932722.84,
        ha_approved: 1243287192.54,
        ona_approved: 413645530.3,
        pa_obligated: 2998518794.48,
        pa_obligated_cat_ab: 1293208363.94,
        pa_obligated_cat_c_g: 1442148828.27,
        hmgp_obligated: 0,
        ia_load_date: '2026-11-21T00:00:00.000Z',
        pa_load_date: null,
      },
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('1656932722.84');
    expect(text).toContain('HMGP obligated (USD):** 0');
    expect(text).toContain('PA data load date:** null');
  });

  it('keeps an actual all-null funding summary row', async () => {
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
    const output = femaGetDisaster.output.parse(result.structuredContent);
    expect(Object.values(output.funding ?? {})).toEqual(Array(10).fill(null));
    expect(JSON.stringify(result.content)).toContain('IHP approved (USD):** null');
  });

  it.each([
    ['has no disaster funding summary row', vi.fn().mockResolvedValue(undefined)],
    [
      'disaster funding summary could not be read',
      vi.fn().mockRejectedValue(serviceUnavailable('Unavailable')),
    ],
  ])('combines "%s" with the partial areas notice', async (notice, fetchDisasterFunding) => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({ rows: [makeAreaRow()], count: 2 }),
      fetchDisasterFunding,
    });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
    expect(result.structuredContent).not.toHaveProperty('funding');
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringMatching(new RegExp(`Returned 1 of 2 designated-area rows.*${notice}`)),
    });
    expect(JSON.stringify(result.content)).toContain(notice);
  });

  it.each([
    new TypeError('Unexpected service bug'),
    new McpError(JsonRpcErrorCode.RequestCancelled, 'Cancelled'),
  ])('propagates a funding %s when the declaration exists', async (error) => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({ rows: [makeAreaRow()], count: 1 }),
      fetchDisasterFunding: vi.fn().mockRejectedValue(error),
    });
    await expect(
      femaGetDisaster.handler(
        { disaster_number: 4781 },
        createMockContext({ errors: femaGetDisaster.errors }),
      ),
    ).rejects.toBe(error);
  });

  it('aborts the concurrent funding read when the declaration does not exist', async () => {
    const fetchDisasterFunding = vi.fn().mockRejectedValue(new TypeError('Unexpected service bug'));
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      fetchDisasterFunding,
    });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 9999 });
    expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'not_found' } } });
    expect(fetchDisasterFunding.mock.calls[0]?.[2].aborted).toBe(true);
  });
  it('renders each area designation, including legacy IA and no programs (#60)', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          makeAreaRow({
            designatedArea: 'Bexar (County)',
            fipsCountyCode: '029',
            ihProgramDeclared: false,
            paProgramDeclared: true,
            hmProgramDeclared: true,
          }),
          makeAreaRow({
            designatedArea: 'Harris (County)',
            iaProgramDeclared: true,
            ihProgramDeclared: false,
            hmProgramDeclared: true,
          }),
          makeAreaRow({
            designatedArea: 'Sparse area',
            fipsStateCode: undefined,
            fipsCountyCode: undefined,
            ihProgramDeclared: false,
            paProgramDeclared: false,
            hmProgramDeclared: false,
          }),
        ],
        count: 3,
      }),
    });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4332 });
    expect(result.structuredContent).toMatchObject({
      designated_areas: [
        { ia_declared: false, pa_declared: true, hm_declared: true },
        { ia_declared: true, pa_declared: true, hm_declared: true },
        { ia_declared: false, pa_declared: false, hm_declared: false },
      ],
    });
    const text = result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    expect(text).toContain('- Bexar (County) (FIPS 48029) — PA, HM');
    expect(text).toContain('- Harris (County) (FIPS 48201) — IA, PA, HM');
    expect(text).toContain('- Sparse area — None');
    expect(femaGetDisaster.annotations?.openWorldHint).toBe(true);
  });
  it('reports legacy-only IA on both surfaces (#57)', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ iaProgramDeclared: true, ihProgramDeclared: false })],
        count: 1,
      }),
    });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 1379 });
    expect(result.structuredContent).toMatchObject({ ia_declared: true });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('Individual Assistance (IA)') }),
      ]),
    );
  });
  it('characterizes modern IHP-only declarations on both surfaces', async () => {
    const fetchDisasters = vi.fn().mockResolvedValue({
      rows: [makeAreaRow({ iaProgramDeclared: false, ihProgramDeclared: true })],
      count: 1,
    });
    await setMock({ fetchDisasters });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
    expect(result.structuredContent).toMatchObject({ ia_declared: true, designated_area_count: 1 });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('Individual Assistance (IA)') }),
      ]),
    );
    expect(fetchDisasters).toHaveBeenCalledTimes(1);
  });
  it.each([9999, 32768])(
    'retains not_found code and recovery on both surfaces for %s (#54)',
    async (disaster_number) => {
      const fetchDisasters = vi.fn().mockResolvedValue({ rows: [], count: 0 });
      await setMock({ fetchDisasters });
      const result = await runToolContract(femaGetDisaster, { disaster_number });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.NotFound,
          data: {
            reason: 'not_found',
            recovery: { hint: expect.stringContaining('fema_search_disasters') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain('fema_search_disasters');
      expect(fetchDisasters).toHaveBeenCalledTimes(disaster_number > 32767 ? 0 : 1);
    },
  );

  it.each([2, 1000])('keeps complete declarations unchanged at %s rows (#54)', async (count) => {
    const fetchDisasters = vi
      .fn()
      .mockResolvedValue({ rows: Array.from({ length: count }, () => makeAreaRow()), count });
    await setMock({ fetchDisasters });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      designated_area_count: count,
      ia_declared: true,
      pa_declared: true,
    });
    for (const key of ['areas_truncated', 'total_designated_area_count', 'notice'])
      expect(result.structuredContent).not.toHaveProperty(key);
    expect(fetchDisasters).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'discloses partial area and program evidence on both surfaces: %s (#54)',
    async (positive) => {
      const fetchDisasters = vi.fn().mockResolvedValue({
        rows: Array.from({ length: 1000 }, () =>
          makeAreaRow({
            ihProgramDeclared: positive,
            paProgramDeclared: false,
            hmProgramDeclared: false,
          }),
        ),
        count: 1200,
      });
      await setMock({ fetchDisasters });
      const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        areas_truncated: true,
        total_designated_area_count: 1200,
        designated_area_count: 1000,
        ia_declared: positive,
        pa_declared: false,
        notice: expect.stringContaining('program flags cover only fetched rows'),
      });
      const text = result.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
      expect(text).toContain('1000 of 1200');
      expect(text).toContain('fema_query_dataset');
      expect(text).not.toContain('**Programs Declared:** None');
      expect(fetchDisasters).toHaveBeenCalledTimes(1);
      expect(fetchDisasters.mock.calls[0]?.[0].top).toBe(1000);
    },
  );

  beforeEach(async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          makeAreaRow(),
          makeAreaRow({ designatedArea: 'Montgomery County', fipsCountyCode: '339' }),
        ],
        count: 2,
      }),
    });
  });

  it('returns all designated areas for a disaster', async () => {
    const ctx = createMockContext({ errors: femaGetDisaster.errors });
    const input = femaGetDisaster.input.parse({ disaster_number: 4781 });
    const result = await femaGetDisaster.handler(input, ctx);
    expect(result.disaster_number).toBe(4781);
    expect(result.title).toBe('HURRICANE HELENE');
    expect(result.state).toBe('TX');
    expect(result.designated_areas).toHaveLength(2);
    expect(result.designated_area_count).toBe(2);
    expect(result.ia_declared).toBe(true);
    expect(result.pa_declared).toBe(true);
  });

  it('retains modern IHP-only IA when the legacy flag is false', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          makeAreaRow({
            ihProgramDeclared: true,
            iaProgramDeclared: false,
          }),
        ],
        count: 1,
      }),
    });
    const ctx = createMockContext({ errors: femaGetDisaster.errors });
    const input = femaGetDisaster.input.parse({ disaster_number: 4781 });
    const result = await femaGetDisaster.handler(input, ctx);
    expect(result.ia_declared).toBe(true);
  });

  it('ia_declared is true when any area row has ihProgramDeclared true (OR rollup)', async () => {
    // Some rows may have ihProgramDeclared: false even though the disaster has IHP declared.
    // The rollup must OR across all rows, not take the first row's value.
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          makeAreaRow({ ihProgramDeclared: false }), // first row is false
          makeAreaRow({ ihProgramDeclared: false, designatedArea: 'Bexar County' }),
          makeAreaRow({ ihProgramDeclared: true, designatedArea: 'Travis County' }), // later row is true
        ],
        count: 3,
      }),
    });
    const ctx = createMockContext({ errors: femaGetDisaster.errors });
    const input = femaGetDisaster.input.parse({ disaster_number: 4781 });
    const result = await femaGetDisaster.handler(input, ctx);
    expect(result.ia_declared).toBe(true);
    expect(result.designated_area_count).toBe(3);
  });

  it('includes FIPS codes when present', async () => {
    const ctx = createMockContext({ errors: femaGetDisaster.errors });
    const input = femaGetDisaster.input.parse({ disaster_number: 4781 });
    const result = await femaGetDisaster.handler(input, ctx);
    expect(result.designated_areas[0]).toMatchObject({
      area: 'Harris County',
      fips_state_code: '48',
      fips_county_code: '201',
    });
  });

  it('throws not_found when disaster_number has no rows', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    });
    const ctx = createMockContext({ errors: femaGetDisaster.errors });
    const input = femaGetDisaster.input.parse({ disaster_number: 9999 });
    await expect(femaGetDisaster.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'not_found' },
    });
  });

  it('throws not_found without calling the service when disaster_number > 32767', async () => {
    const fetchDisastersMock = vi.fn().mockResolvedValue({ rows: [], count: 0 });
    await setMock({ fetchDisasters: fetchDisastersMock });
    const ctx = createMockContext({ errors: femaGetDisaster.errors });
    const input = femaGetDisaster.input.parse({ disaster_number: 32768 });
    await expect(femaGetDisaster.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'not_found' },
    });
    // Guard fires before the API call
    expect(fetchDisastersMock).not.toHaveBeenCalled();
  });

  it('handles sparse rows (missing optional dates)', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          {
            disasterNumber: 4781,
            declarationTitle: 'SPARSE DISASTER',
            state: 'FL',
            // no incidentBeginDate, no incidentEndDate, no stateName
          },
        ],
        count: 1,
      }),
    });
    const ctx = createMockContext({ errors: femaGetDisaster.errors });
    const input = femaGetDisaster.input.parse({ disaster_number: 4781 });
    const result = await femaGetDisaster.handler(input, ctx);
    expect(result.incident_begin_date).toBeUndefined();
    expect(result.incident_end_date).toBeUndefined();
    expect(result.ia_declared).toBe(false);
  });

  it('formats output with disaster number, programs, and areas', () => {
    const output = {
      disaster_number: 4781,
      title: 'TEST DISASTER',
      state: 'TX',
      incident_type: 'Hurricane',
      declaration_type: 'DR',
      declaration_date: '2024-01-01T00:00:00.000Z',
      incident_begin_date: '2024-01-01T00:00:00.000Z',
      ia_declared: true,
      pa_declared: false,
      hm_declared: false,
      designated_areas: [
        {
          area: 'Harris County',
          fips_state_code: '48',
          fips_county_code: '201',
          ia_declared: true,
          pa_declared: false,
          hm_declared: false,
        },
      ],
      designated_area_count: 1,
    };
    const blocks = femaGetDisaster.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('DR-4781');
    expect(text).toContain('TEST DISASTER');
    expect(text).toContain('Individual Assistance (IA)');
    expect(text).toContain('Harris County');
    expect(text).toContain('FIPS 48201');
  });

  it.each([
    ['FM', 5634],
    ['EM', 3600],
  ] as const)(
    'format prefixes the disaster number with the real %s declaration type',
    (type, num) => {
      const output = {
        disaster_number: num,
        title: 'TEST EVENT',
        state: 'TX',
        incident_type: 'Fire',
        declaration_type: type,
        declaration_date: '2024-01-01T00:00:00.000Z',
        ia_declared: false,
        pa_declared: false,
        hm_declared: false,
        designated_areas: [
          { area: 'Harris County', ia_declared: false, pa_declared: true, hm_declared: false },
        ],
        designated_area_count: 1,
      };
      const text = (femaGetDisaster.format!(output)[0] as { text: string }).text;
      expect(text).toContain(`${type}-${num}`);
      expect(text).not.toContain(`DR-${num}`);
    },
  );

  it('format falls back to a type-agnostic label when declaration_type is absent', () => {
    const output = {
      disaster_number: 9999,
      title: 'UNTYPED EVENT',
      state: 'CA',
      incident_type: 'Flood',
      declaration_type: '',
      declaration_date: '2024-03-01T00:00:00.000Z',
      ia_declared: false,
      pa_declared: false,
      hm_declared: false,
      designated_areas: [
        { area: 'Los Angeles County', ia_declared: false, pa_declared: true, hm_declared: false },
      ],
      designated_area_count: 1,
    };
    const text = (femaGetDisaster.format!(output)[0] as { text: string }).text;
    expect(text).toContain('Disaster #9999');
    expect(text).not.toContain('DR-9999');
    expect(text).not.toContain('-9999');
  });
});

describe('femaGetDisaster — ia_application_deadline (#87)', () => {
  const UNPUBLISHED = 'Not published (does not mean applications are closed)';

  function textOf(result: { content: unknown[] }): string {
    return (result.content as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n');
  }

  /** Live-captured DR-4935 rows (TX, 2026-09-01, mixed IA and non-IA areas). */
  const dr4935Rows = [
    {
      disasterNumber: 4935,
      declarationTitle: 'SEVERE STORMS, STRAIGHT-LINE WINDS, TORNADOES, AND FLOODING',
      state: 'TX',
      incidentType: 'Flood',
      declarationType: 'DR',
      declarationDate: '2026-09-01T00:00:00.000Z',
      incidentBeginDate: '2026-07-12T00:00:00.000Z',
      incidentEndDate: '2026-08-04T00:00:00.000Z',
      iaProgramDeclared: false,
      ihProgramDeclared: true,
      paProgramDeclared: true,
      hmProgramDeclared: false,
      designatedArea: 'Bandera County',
      fipsStateCode: '48',
      fipsCountyCode: '019',
      lastIAFilingDate: '2027-01-28T00:00:00.000Z',
    },
    {
      disasterNumber: 4935,
      declarationTitle: 'SEVERE STORMS, STRAIGHT-LINE WINDS, TORNADOES, AND FLOODING',
      state: 'TX',
      incidentType: 'Flood',
      declarationType: 'DR',
      declarationDate: '2026-09-01T00:00:00.000Z',
      incidentBeginDate: '2026-07-12T00:00:00.000Z',
      incidentEndDate: '2026-08-04T00:00:00.000Z',
      iaProgramDeclared: false,
      ihProgramDeclared: false,
      paProgramDeclared: true,
      hmProgramDeclared: false,
      designatedArea: 'Edwards County',
      fipsStateCode: '48',
      fipsCountyCode: '137',
      lastIAFilingDate: '2027-01-28T00:00:00.000Z',
    },
  ];

  /** Live-captured DR-4827 row (NC, extended deadline matching FEMA 2025-03-07 press release). */
  const dr4827Row = {
    disasterNumber: 4827,
    declarationTitle: 'TROPICAL STORM HELENE',
    state: 'NC',
    incidentType: 'Tropical Storm',
    declarationType: 'DR',
    declarationDate: '2024-09-28T00:00:00.000Z',
    incidentBeginDate: '2024-09-25T00:00:00.000Z',
    incidentEndDate: '2024-12-18T00:00:00.000Z',
    iaProgramDeclared: false,
    ihProgramDeclared: true,
    paProgramDeclared: true,
    hmProgramDeclared: true,
    designatedArea: 'Buncombe County',
    fipsStateCode: '37',
    fipsCountyCode: '021',
    lastIAFilingDate: '2025-04-07T00:00:00.000Z',
  };

  /** Live-captured DR-4960 row (SD, IHP declared with null lastIAFilingDate). */
  const dr4960Row = {
    disasterNumber: 4960,
    declarationTitle: 'SEVERE STORM AND STRAIGHT-LINE WINDS',
    state: 'SD',
    incidentType: 'Severe Storm',
    declarationType: 'DR',
    declarationDate: '2026-12-01T00:00:00.000Z',
    incidentBeginDate: '2026-08-11T00:00:00.000Z',
    incidentEndDate: '2026-08-12T00:00:00.000Z',
    iaProgramDeclared: false,
    ihProgramDeclared: true,
    paProgramDeclared: true,
    hmProgramDeclared: false,
    designatedArea: 'Rosebud Indian Reservation',
    fipsStateCode: '46',
    fipsCountyCode: '000',
    lastIAFilingDate: null,
  };

  it('characterizes non-IA declarations as omitting ia_application_deadline on both surfaces', async () => {
    const fetchDisasters = vi.fn().mockResolvedValue({
      rows: [
        makeAreaRow({
          disasterNumber: 4899,
          iaProgramDeclared: false,
          ihProgramDeclared: false,
          paProgramDeclared: true,
          lastIAFilingDate: null,
        }),
      ],
      count: 1,
    });
    const fetchDisasterFunding = vi.fn().mockResolvedValue(undefined);
    await setMock({ fetchDisasters, fetchDisasterFunding });

    const result = await runToolContract(femaGetDisaster, { disaster_number: 4899 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ ia_declared: false, pa_declared: true });
    expect(result.structuredContent).not.toHaveProperty('ia_application_deadline');
    expect(renderedText(textOf(result)).join('\n')).not.toContain('IA Application Deadline');
    expect(fetchDisasters).toHaveBeenCalledTimes(1);
    expect(fetchDisasterFunding).toHaveBeenCalledTimes(1);
  });

  it('characterizes areas_truncated with ia_declared false omitting deadline and keeping partial-coverage notice', async () => {
    const fetchDisasters = vi.fn().mockResolvedValue({
      rows: Array.from({ length: 1000 }, () =>
        makeAreaRow({
          iaProgramDeclared: false,
          ihProgramDeclared: false,
          paProgramDeclared: true,
          lastIAFilingDate: null,
        }),
      ),
      count: 1200,
    });
    await setMock({ fetchDisasters });

    const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      areas_truncated: true,
      ia_declared: false,
      notice:
        'Returned 1000 of 1200 designated-area rows; program flags cover only fetched rows. False flags do not establish absence in the full declaration. Use fema_query_dataset with DisasterDeclarationsSummaries and filter disasterNumber eq 4781 for the full rows.',
    });
    expect(result.structuredContent).not.toHaveProperty('ia_application_deadline');
    expect(renderedText(textOf(result)).join('\n')).not.toContain('IA Application Deadline');
  });

  it.each([
    ['DR-4935 (modern IHP)', 4935, dr4935Rows, '2027-01-28T00:00:00.000Z'],
    ['DR-4827 (extended IHP)', 4827, [dr4827Row], '2025-04-07T00:00:00.000Z'],
    [
      'EM-3331 (EM with IHP)',
      3331,
      [
        makeAreaRow({
          disasterNumber: 3331,
          declarationType: 'EM',
          declarationDate: '2011-08-27T00:00:00.000Z',
          iaProgramDeclared: false,
          ihProgramDeclared: true,
          designatedArea: 'Hartford County',
          lastIAFilingDate: '2011-11-01T00:00:00.000Z',
        }),
      ],
      '2011-11-01T00:00:00.000Z',
    ],
    [
      'EM-3140 (EM with legacy IA after non-IA rows)',
      3140,
      [
        makeAreaRow({
          disasterNumber: 3140,
          declarationType: 'EM',
          declarationDate: '1999-09-01T00:00:00.000Z',
          iaProgramDeclared: false,
          ihProgramDeclared: false,
          designatedArea: 'Tehama County',
          lastIAFilingDate: '2000-01-10T00:00:00.000Z',
        }),
        makeAreaRow({
          disasterNumber: 3140,
          declarationType: 'EM',
          declarationDate: '1999-09-01T00:00:00.000Z',
          iaProgramDeclared: true,
          ihProgramDeclared: false,
          designatedArea: 'Butte County',
          lastIAFilingDate: '2000-01-10T00:00:00.000Z',
        }),
      ],
      '2000-01-10T00:00:00.000Z',
    ],
    [
      'DR-1427 (legacy iaProgramDeclared)',
      1427,
      [
        makeAreaRow({
          disasterNumber: 1427,
          declarationType: 'DR',
          declarationDate: '2002-07-11T00:00:00.000Z',
          iaProgramDeclared: true,
          ihProgramDeclared: false,
          lastIAFilingDate: '2002-09-24T00:00:00.000Z',
        }),
      ],
      '2002-09-24T00:00:00.000Z',
    ],
  ])(
    'returns verbatim ISO ia_application_deadline on both surfaces for %s with zero extra requests',
    async (_label, disasterNumber, rows, expectedDeadline) => {
      const fetchDisasters = vi.fn().mockResolvedValue({ rows, count: rows.length });
      const fetchDisasterFunding = vi.fn().mockResolvedValue({});
      await setMock({ fetchDisasters, fetchDisasterFunding });

      const result = await runToolContract(femaGetDisaster, { disaster_number: disasterNumber });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        ia_declared: true,
        ia_application_deadline: expectedDeadline,
      });
      const parsed = renderedText(textOf(result)).join('\n');
      expect(parsed).toContain(`IA Application Deadline: ${expectedDeadline}`);
      expect(fetchDisasters).toHaveBeenCalledTimes(1);
      expect(fetchDisasterFunding).toHaveBeenCalledTimes(1);
      expect(fetchDisasters.mock.calls[0]?.[0].select).toContain('lastIAFilingDate');
    },
  );

  it.each([
    ['DR-4960 (IHP null)', 4960, [dr4960Row]],
    [
      'DR-1689 (legacy IA null)',
      1689,
      [
        makeAreaRow({
          disasterNumber: 1689,
          declarationDate: '2007-03-13T00:00:00.000Z',
          iaProgramDeclared: true,
          ihProgramDeclared: false,
          lastIAFilingDate: null,
        }),
      ],
    ],
    [
      'IA with blank string',
      4781,
      [makeAreaRow({ ihProgramDeclared: true, lastIAFilingDate: '   \t ' })],
    ],
    [
      'IA with omitted lastIAFilingDate (sparse payload)',
      4781,
      [makeAreaRow({ ihProgramDeclared: true })],
    ],
  ])('returns explicit null and unpublished label for %s', async (_label, disasterNumber, rows) => {
    await setMock({ fetchDisasters: vi.fn().mockResolvedValue({ rows, count: rows.length }) });
    const result = await runToolContract(femaGetDisaster, { disaster_number: disasterNumber });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      ia_declared: true,
      ia_application_deadline: null,
    });
    expect(renderedText(textOf(result)).join('\n')).toContain(
      `IA Application Deadline: ${UNPUBLISHED}`,
    );
  });

  it('picks the latest trimmed ISO deadline when rows diverge', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          makeAreaRow({
            designatedArea: 'County A',
            lastIAFilingDate: ' 2025-02-07T00:00:00.000Z ',
          }),
          makeAreaRow({ designatedArea: 'County B', lastIAFilingDate: null }),
          makeAreaRow({ designatedArea: 'County C', lastIAFilingDate: '2025-04-07T00:00:00.000Z' }),
          makeAreaRow({ designatedArea: 'County D', lastIAFilingDate: '2025-03-07T00:00:00.000Z' }),
        ],
        count: 4,
      }),
    });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
    expect(result.structuredContent).toMatchObject({
      ia_declared: true,
      ia_application_deadline: '2025-04-07T00:00:00.000Z',
    });
    expect(renderedText(textOf(result)).join('\n')).toContain(
      'IA Application Deadline: 2025-04-07T00:00:00.000Z',
    );
  });

  it.each([
    ['complete non-IA with stray date', 1, 1],
    ['truncated non-IA with stray date', 1000, 1200],
  ])(
    'omits ia_application_deadline on both surfaces for %s without altering notices',
    async (_label, rowCount, totalCount) => {
      const fetchDisasters = vi.fn().mockResolvedValue({
        rows: Array.from({ length: rowCount }, () =>
          makeAreaRow({
            iaProgramDeclared: false,
            ihProgramDeclared: false,
            paProgramDeclared: true,
            lastIAFilingDate: '2027-01-28T00:00:00.000Z',
          }),
        ),
        count: totalCount,
      });
      await setMock({ fetchDisasters });

      const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ ia_declared: false });
      expect(result.structuredContent).not.toHaveProperty('ia_application_deadline');
      expect(renderedText(textOf(result)).join('\n')).not.toContain('IA Application Deadline');
      if (totalCount > rowCount) {
        expect(result.structuredContent).toMatchObject({
          areas_truncated: true,
          notice:
            'Returned 1000 of 1200 designated-area rows; program flags cover only fetched rows. False flags do not establish absence in the full declaration. Use fema_query_dataset with DisasterDeclarationsSummaries and filter disasterNumber eq 4781 for the full rows.',
        });
      }
    },
  );

  it('keeps ia_application_deadline alongside the partial-coverage notice when areas_truncated has IA', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: Array.from({ length: 1000 }, () =>
          makeAreaRow({
            ihProgramDeclared: true,
            lastIAFilingDate: '2027-01-28T00:00:00.000Z',
          }),
        ),
        count: 1200,
      }),
    });
    const result = await runToolContract(femaGetDisaster, { disaster_number: 4781 });
    expect(result.structuredContent).toMatchObject({
      areas_truncated: true,
      ia_declared: true,
      ia_application_deadline: '2027-01-28T00:00:00.000Z',
      notice: expect.stringContaining('Returned 1000 of 1200 designated-area rows'),
    });
    expect(renderedText(textOf(result)).join('\n')).toContain(
      'IA Application Deadline: 2027-01-28T00:00:00.000Z',
    );
  });

  it('renders literal Markdown and falls back to JSON for multiline ia_application_deadline', () => {
    const base = {
      disaster_number: 4935,
      title: 'FLOOD',
      state: 'TX',
      incident_type: 'Flood',
      declaration_type: 'DR',
      declaration_date: '2026-09-01T00:00:00.000Z',
      ia_declared: true,
      pa_declared: true,
      hm_declared: false,
      designated_areas: [
        { area: 'Bandera County', ia_declared: true, pa_declared: true, hm_declared: false },
      ],
      designated_area_count: 1,
    };
    const inlineValue = '*2027-01-28* [ext](https://example.com) <b>x</b> &amp;';
    const parsedInline = femaGetDisaster.output.parse({
      ...base,
      ia_application_deadline: inlineValue,
    });
    const inlineBlocks = femaGetDisaster.format!(parsedInline);
    expect(renderedText((inlineBlocks[0] as { text: string }).text).join('\n')).toContain(
      `IA Application Deadline: ${inlineValue}`,
    );

    const multiline = femaGetDisaster.output.parse({
      ...base,
      ia_application_deadline: '2027-01-28\n2027-02-28',
    });
    const multilineText = (femaGetDisaster.format!(multiline)[0] as { text: string }).text;
    expect(jsonFallback(multilineText)).toEqual(multiline);
  });
});

describe('femaGetDisaster — recovery_centers (#88)', () => {
  function textOf(result: { content: unknown[] }): string {
    return (result.content as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n');
  }

  /** Live-captured DR-4957 centers (single-line notes; includes secondary_disaster: 4957). */
  const dr4957Features = [
    {
      attributes: {
        drc_id: 51688.0,
        primary_disaster: 4957,
        secondary_disaster: null,
        drc_name: 'John H. Dickerson Community Center (MARC)',
        drc_type_cd: 'DRC',
        drc_type_desc: 'Disaster Recovery Center',
        street_1: '307 S Martin Luther King Blvd',
        street_2: null,
        city: 'DAYTONA BEACH',
        county_parish: 'VOLUSIA',
        state: 'FL',
        zip: '32114',
        latitude: 29.20428,
        longitude: -81.026165,
        status: 'Open',
        actual_open_date: 1796965200000,
        planned_close_date: 1799384400000,
        temp_close_start_dt: null,
        temp_close_end_dt: null,
        sunday_open_tm: '07:00',
        sunday_close_tm: '19:00',
        monday_open_tm: '07:00',
        monday_close_tm: '19:00',
        tuesday_open_tm: null,
        tuesday_close_tm: null,
        wednesday_open_tm: null,
        wednesday_close_tm: null,
        thursday_open_tm: null,
        thursday_close_tm: null,
        friday_open_tm: null,
        friday_close_tm: null,
        saturday_open_tm: null,
        saturday_close_tm: null,
        notes: 'This center will be closed on New Years Day.',
        last_report_date: 1798400537000,
      },
    },
    {
      attributes: {
        drc_id: 51671.0,
        primary_disaster: 4956,
        secondary_disaster: 4957,
        drc_name: 'UF/IFAS Extension Brevard County (MARC)',
        drc_type_cd: 'DRC',
        drc_type_desc: 'Disaster Recovery Center',
        street_1: '3695 Lake Dr',
        street_2: null,
        city: 'COCOA',
        county_parish: 'BREVARD',
        state: 'FL',
        zip: '32926',
        latitude: 28.359486,
        longitude: -80.781396,
        status: 'Open',
        actual_open_date: 1796014800000,
        planned_close_date: 1800162000000,
        temp_close_start_dt: null,
        temp_close_end_dt: null,
        sunday_open_tm: '08:00',
        sunday_close_tm: '19:00',
        monday_open_tm: null,
        monday_close_tm: null,
        tuesday_open_tm: null,
        tuesday_close_tm: null,
        wednesday_open_tm: null,
        wednesday_close_tm: null,
        thursday_open_tm: null,
        thursday_close_tm: null,
        friday_open_tm: null,
        friday_close_tm: null,
        saturday_open_tm: null,
        saturday_close_tm: null,
        notes: 'Closed New Years Day.',
        last_report_date: 1798400571000,
      },
    },
  ];

  /** Live-captured DR-4935 center with CRLF + trailing space in notes. */
  const dr4935LasPalmasFeature = {
    attributes: {
      drc_id: 51655.0,
      primary_disaster: 4935,
      secondary_disaster: null,
      drc_name: 'Las Palmas Branch Library',
      drc_type_cd: 'DRC',
      drc_type_desc: 'Disaster Recovery Center',
      street_1: '515 Castroville Rd',
      street_2: null,
      city: 'SAN ANTONIO',
      county_parish: 'BEXAR',
      state: 'TX',
      zip: '78237',
      latitude: 29.418088,
      longitude: -98.549615,
      status: 'Open',
      actual_open_date: 1794286800000,
      planned_close_date: null,
      temp_close_start_dt: null,
      temp_close_end_dt: null,
      sunday_open_tm: null,
      sunday_close_tm: null,
      monday_open_tm: '12:30',
      monday_close_tm: '19:30',
      tuesday_open_tm: '12:30',
      tuesday_close_tm: '19:30',
      wednesday_open_tm: null,
      wednesday_close_tm: null,
      thursday_open_tm: null,
      thursday_close_tm: null,
      friday_open_tm: null,
      friday_close_tm: null,
      saturday_open_tm: null,
      saturday_close_tm: null,
      notes: 'DRC 2 Las Palmas Library will be closing on the 29th of December. \r\n',
      last_report_date: 1798500402000,
    },
  };

  it('returns primary and secondary open centers on both surfaces with travel notice and caches across calls', async () => {
    drcFetchMock.mockResolvedValueOnce(drcJsonResponse({ features: dr4957Features }));
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          makeAreaRow({
            disasterNumber: 4957,
            state: 'FL',
            ihProgramDeclared: true,
            lastIAFilingDate: '2027-02-24T00:00:00.000Z',
          }),
        ],
        count: 1,
      }),
    });

    const first = await runToolContract(femaGetDisaster, { disaster_number: 4957 });
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({
      ia_declared: true,
      ia_application_deadline: '2027-02-24T00:00:00.000Z',
      recovery_centers: [
        {
          drc_id: 51671,
          name: 'UF/IFAS Extension Brevard County (MARC)',
          primary_disaster: 4956,
          secondary_disaster: 4957,
          county: 'BREVARD',
        },
        {
          drc_id: 51688,
          name: 'John H. Dickerson Community Center (MARC)',
          primary_disaster: 4957,
          county: 'VOLUSIA',
        },
      ],
      notice: expect.stringMatching(/status can lag.*notes.*last_report_date/i),
    });

    const parsed = renderedText(textOf(first)).join('\n');
    expect(parsed).toContain('Open Disaster Recovery Centers (2)');
    expect(parsed).toContain('UF/IFAS Extension Brevard County (MARC)');
    expect(parsed).toContain('Secondary Disaster: 4957');
    expect(parsed).toContain('John H. Dickerson Community Center (MARC)');
    expect(parsed).toContain('307 S Martin Luther King Blvd, DAYTONA BEACH, FL, 32114');
    expect(parsed).toContain('sunday: 07:00–19:00; monday: 07:00–19:00');
    expect(parsed).toMatch(/status can lag.*notes.*last_report_date/i);
    expect(drcFetchMock).toHaveBeenCalledTimes(1);

    // Repeat call for DR-4956 hits the cached Layer 0 snapshot with zero extra DRC HTTP calls
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4956, state: 'FL', ihProgramDeclared: true })],
        count: 1,
      }),
    });
    const second = await runToolContract(femaGetDisaster, { disaster_number: 4956 });
    expect(second.structuredContent).toMatchObject({
      recovery_centers: [{ drc_id: 51671, primary_disaster: 4956, secondary_disaster: 4957 }],
    });
    expect(drcFetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns recovery_centers: [] with no travel or failure notice when an IA disaster has 0 open centers', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4332, ihProgramDeclared: true })],
        count: 1,
      }),
    });

    const result = await runToolContract(femaGetDisaster, { disaster_number: 4332 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      ia_declared: true,
      recovery_centers: [],
    });
    expect(result.structuredContent).not.toHaveProperty('notice');
    const parsed = renderedText(textOf(result)).join('\n');
    expect(parsed).toContain('Open Disaster Recovery Centers (0)');
    expect(parsed).toContain('None currently listed as open.');
    expect(drcFetchMock).toHaveBeenCalledTimes(1);
  });

  it('omits recovery_centers and makes zero ArcGIS requests for non-IA and not_found declarations', async () => {
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [
          makeAreaRow({
            disasterNumber: 4967,
            iaProgramDeclared: false,
            ihProgramDeclared: false,
            paProgramDeclared: true,
          }),
        ],
        count: 1,
      }),
    });
    const nonIa = await runToolContract(femaGetDisaster, { disaster_number: 4967 });
    expect(nonIa.isError).not.toBe(true);
    expect(nonIa.structuredContent).not.toHaveProperty('recovery_centers');
    expect(nonIa.structuredContent).not.toHaveProperty('notice');
    expect(renderedText(textOf(nonIa)).join('\n')).not.toContain('Open Disaster Recovery Centers');
    expect(drcFetchMock).toHaveBeenCalledTimes(0);

    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    });
    const missing = await runToolContract(femaGetDisaster, { disaster_number: 9999 });
    expect(missing.isError).toBe(true);
    expect(drcFetchMock).toHaveBeenCalledTimes(0);

    const outOfRange = await runToolContract(femaGetDisaster, { disaster_number: 32768 });
    expect(outOfRange.isError).toBe(true);
    expect(drcFetchMock).toHaveBeenCalledTimes(0);
  });

  it('overlaps DRC fetch with an in-flight funding read once declaration rows resolve', async () => {
    const fundingGate = Promise.withResolvers<Record<string, unknown>>();
    let drcStartedWhileFundingPending = false;
    drcFetchMock.mockImplementationOnce(async () => {
      drcStartedWhileFundingPending = true;
      return drcJsonResponse({ features: dr4957Features });
    });
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4957, ihProgramDeclared: true })],
        count: 1,
      }),
      fetchDisasterFunding: vi.fn().mockReturnValue(fundingGate.promise),
    });

    const pending = runToolContract(femaGetDisaster, { disaster_number: 4957 });
    await vi.waitFor(() => expect(drcStartedWhileFundingPending).toBe(true));
    fundingGate.resolve({});
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      recovery_centers: [{ drc_id: 51671 }, { drc_id: 51688 }],
    });
  });

  it.each([
    [
      'ArcGIS HTTP 200 error',
      () => drcJsonResponse({ error: { code: 400, message: 'Failed to execute query.' } }),
    ],
    ['HTTP 503', () => new Response('unavailable', { status: 503 })],
    [
      'HTML maintenance page',
      () => new Response('<html><body>Down</body></html>', { status: 200 }),
    ],
    ['malformed JSON', () => new Response('{bad json', { status: 200 })],
    ['schema failure', () => drcJsonResponse({ features: 'not-an-array' })],
  ] as const)(
    'degrades DRC %s into a notice composed with areas_truncated and funding failure',
    async (_label, buildResponse) => {
      drcFetchMock.mockResolvedValueOnce(buildResponse());
      await setMock({
        fetchDisasters: vi.fn().mockResolvedValue({
          rows: [makeAreaRow({ disasterNumber: 4935, ihProgramDeclared: true })],
          count: 2,
        }),
        fetchDisasterFunding: vi.fn().mockRejectedValue(serviceUnavailable('Funding down')),
      });

      const result = await runToolContract(femaGetDisaster, { disaster_number: 4935 });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).not.toHaveProperty('recovery_centers');
      expect(result.structuredContent).toMatchObject({
        areas_truncated: true,
        notice: expect.stringMatching(
          /Returned 1 of 2 designated-area rows.*funding summary could not be read.*Disaster Recovery Centers could not be read/,
        ),
      });
      expect(renderedText(textOf(result)).join('\n')).toContain(
        'Open Disaster Recovery Centers could not be read',
      );
    },
  );

  it('degrades a 5s DRC timeout into a notice without failing the declaration', async () => {
    vi.useFakeTimers();
    drcFetchMock.mockImplementationOnce(
      (_url, options: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          });
        }),
    );
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4935, ihProgramDeclared: true })],
        count: 1,
      }),
    });

    const pending = runToolContract(femaGetDisaster, { disaster_number: 4935 });
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await pending;
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).not.toHaveProperty('recovery_centers');
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining('Open Disaster Recovery Centers could not be read'),
    });
  });

  it('propagates caller cancellation with exact abort reason on both fetch signal and error', async () => {
    let observedSignal: AbortSignal | undefined;
    drcFetchMock.mockImplementationOnce(
      (_url, options: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          observedSignal = options.signal ?? undefined;
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          });
        }),
    );
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4935, ihProgramDeclared: true })],
        count: 1,
      }),
    });

    const controller = new AbortController();
    const cancelReason = new DOMException('Caller cancelled', 'AbortError');
    const pending = femaGetDisaster.handler(
      { disaster_number: 4935 },
      createMockContext({ errors: femaGetDisaster.errors, signal: controller.signal }),
    );

    await vi.waitFor(() => expect(observedSignal).toBeDefined());
    controller.abort(cancelReason);

    await expect(pending).rejects.toBe(cancelReason);
    expect(observedSignal?.aborted).toBe(true);
    expect(observedSignal?.reason).toBe(cancelReason);

    // Through runToolContract, cancellation settles as RequestCancelled preserving the reason text
    const controller2 = new AbortController();
    drcFetchMock.mockImplementationOnce(
      (_url, options: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          });
        }),
    );
    const contractPending = runToolContract(
      femaGetDisaster,
      { disaster_number: 4935 },
      { context: { signal: controller2.signal } },
    );
    await vi.waitFor(() => expect(drcFetchMock).toHaveBeenCalledTimes(2));
    controller2.abort(new DOMException('Caller cancelled', 'AbortError'));
    const contractResult = await contractPending;
    expect(contractResult.isError).toBe(true);
    expect(contractResult.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.RequestCancelled,
        message: expect.stringContaining('Caller cancelled'),
      },
    });
  });

  it.each([
    new TypeError('Unexpected DRC bug'),
    new ReferenceError('Missing reference'),
    new RangeError('Bad disaster number'),
    internalError('Internal DRC failure'),
    new McpError(JsonRpcErrorCode.RequestCancelled, 'Cancelled'),
  ])('propagates fatal DRC %s rather than degrading it into a notice', async (error) => {
    vi.spyOn(getDrcService(), 'getOpenCentersForDisaster').mockRejectedValueOnce(error);
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4935, ihProgramDeclared: true })],
        count: 1,
      }),
    });

    await expect(
      femaGetDisaster.handler(
        { disaster_number: 4935 },
        createMockContext({ errors: femaGetDisaster.errors }),
      ),
    ).rejects.toBe(error);
  });

  it('propagates uninitialized DrcService error and aborts in-flight funding read', async () => {
    resetDrcService();
    const fetchDisasterFunding = vi.fn().mockReturnValue(new Promise(() => {}));
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4935, ihProgramDeclared: true })],
        count: 1,
      }),
      fetchDisasterFunding,
    });

    await expect(
      femaGetDisaster.handler(
        { disaster_number: 4935 },
        createMockContext({ errors: femaGetDisaster.errors }),
      ),
    ).rejects.toThrow(/initDrcService/);
    expect(fetchDisasterFunding.mock.calls[0]?.[2].aborted).toBe(true);
  });

  it('escapes Markdown in single-line DRC fields (#52 Winnsboro) and uses lossless JSON fallback for multiline or edge-spaced notes', async () => {
    // Single-line center with Markdown-sensitive characters renders escaped Markdown
    drcFetchMock.mockResolvedValueOnce(
      drcJsonResponse({
        features: [
          {
            attributes: {
              drc_id: 50052,
              primary_disaster: 4935,
              drc_name: '#52 Winnsboro',
              drc_type_cd: 'MDRC',
              drc_type_desc: 'Mobile *DRC* [unit](https://example.com)',
              street_1: '100 Main St #',
              city: 'Land O&#39; Lakes',
              county_parish: '<b>Bexar</b>',
              state: 'TX',
              zip: '78237',
              status: 'Open',
              monday_open_tm: '08:00',
              monday_close_tm: null,
              notes: 'Call *before* visiting &amp; bring ID',
            },
          },
        ],
      }),
    );
    await setMock({
      fetchDisasters: vi.fn().mockResolvedValue({
        rows: [makeAreaRow({ disasterNumber: 4935, ihProgramDeclared: true })],
        count: 1,
      }),
    });

    const singleLine = await runToolContract(femaGetDisaster, { disaster_number: 4935 });
    const parsed = renderedText(textOf(singleLine)).join('\n');
    for (const expected of [
      '#52 Winnsboro',
      'Mobile *DRC* [unit](https://example.com)',
      '100 Main St #, Land O&#39; Lakes, TX, 78237',
      '<b>Bexar</b>',
      'monday: 08:00–null',
      'Call *before* visiting &amp; bring ID',
    ]) {
      expect(parsed).toContain(expected);
    }

    // Live-captured DR-4935 multiline + trailing-space notes selects lossless compact JSON fallback
    initDrcService();
    drcFetchMock.mockResolvedValueOnce(drcJsonResponse({ features: [dr4935LasPalmasFeature] }));
    const multiline = await runToolContract(femaGetDisaster, { disaster_number: 4935 });
    const primaryBlock = (multiline.content[0] as { text: string }).text;
    const { notice: _notice, ...expectedPayload } = multiline.structuredContent as Record<
      string,
      unknown
    >;
    expect(jsonFallback(primaryBlock)).toEqual(expectedPayload);
    expect(multiline.structuredContent).toMatchObject({
      recovery_centers: [
        {
          drc_id: 51655,
          name: 'Las Palmas Branch Library',
          notes: 'DRC 2 Las Palmas Library will be closing on the 29th of December. \r\n',
        },
      ],
      notice: expect.stringMatching(/status can lag.*notes.*last_report_date/i),
    });

    // Edge-spaced single-line notes also selects lossless compact JSON fallback
    initDrcService();
    drcFetchMock.mockResolvedValueOnce(
      drcJsonResponse({
        features: [
          {
            attributes: {
              drc_id: 51699,
              primary_disaster: 4935,
              drc_name: 'Edge Note Center',
              notes: '  Leading space note  ',
            },
          },
        ],
      }),
    );
    const edgeSpaced = await runToolContract(femaGetDisaster, { disaster_number: 4935 });
    const edgePrimaryBlock = (edgeSpaced.content[0] as { text: string }).text;
    const { notice: _edgeNotice, ...expectedEdgePayload } = edgeSpaced.structuredContent as Record<
      string,
      unknown
    >;
    expect(jsonFallback(edgePrimaryBlock)).toEqual(expectedEdgePayload);
  });
});
