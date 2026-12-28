# FEMA MCP Server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `fema_search_disasters` | Search federal disaster declarations by title, state, incident type, declaration type, date range, and county. Returns deduplicated declaration-level summaries — disaster number (chain key for PA/IA tools), title, state, incident type, dates, programs declared (IA/PA/HM), `ia_application_deadline` when IA is declared, and `designated_area_count`. The primary entry point — "what disasters were declared in Texas in 2025?" | `title` (case-insensitive substring), `state` (2-letter), `incident_type` (case-insensitive substring), `declaration_type` (enum: `DR`/`EM`/`FM`), `date_from` (aliases `declaration_date_from`, `start_date`), `date_to` (aliases `declaration_date_to`, `end_date`), `county` (case-, accent-, punctuation-, `Saint`/`St.`-, and dash-insensitive substring), `limit`, `offset` | `readOnlyHint: true`, `openWorldHint: true` |
| `fema_get_disaster` | Fetch up to 1,000 designated-area rows with each area's IA/PA/HM flags, declaration program evidence, `ia_application_deadline` and open `recovery_centers` when IA is declared, incident period, and county breakdowns. Discloses partial coverage and the upstream total when capped. Includes available funding totals and load dates from `FemaWebDisasterSummaries` v1. | `disaster_number` | `readOnlyHint: true`, `openWorldHint: true` |
| `fema_get_public_assistance` | Public-assistance funded projects for a disaster or state — where federal recovery money went. Returns the applicant ID and available name, project attributes, mitigation amounts, and obligations. Stages a first-page overflow for SQL. Requires `disaster_number` or `state`. | `disaster_number`, `state`, `county` (case-, accent-, punctuation-, `Saint`/`St.`-, and dash-insensitive substring), `limit`, `offset`, `canvas_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `fema_get_housing_assistance` | Individual-assistance housing data for a disaster. Returns IA housing grants by county/ZIP — owner and renter breakdowns, valid registrations, total approved IHP amounts, repair/rental/other-needs amounts, and inspection counts (owners add inspected damage in USD, renters damage-degree counts). Covers HousingAssistanceOwners and HousingAssistanceRenters datasets; `state`, `county`, and `zip_code` filter both before paging. | `disaster_number`, `state`, `county` (case-, accent-, punctuation-, `Saint`/`St.`-, and dash-insensitive substring), `zip_code` (5 digits; alias `zip`), `type` (owners/renters/both), `limit`, `offset`, `canvas_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `fema_search_nfip` | National Flood Insurance Program claims for a state, county, or ZIP. Returns the match count and claim records — amounts paid on building and contents claims, damage estimates, flood zones, cause and occupancy codes, loss dates — newest loss first, paged by `limit`/`offset` within a 100,000-character inline budget. A match over that budget is staged on a DataCanvas table for SQL-based aggregation. Requires at least `state`. | `state`, `county` or `county_code`, `zip_code` (alias `zip`), `flood_event`, `year_from`, `year_to`, `limit`, `offset`, `canvas_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `fema_get_flood_zone` | Look up the mapped FEMA National Flood Hazard Layer (NFHL) flood zone, SFHA status, static BFE/depth/velocity, effective FIRM panel, active LOMR map revisions, and NFIP community for a US street address or WGS84 coordinate pair. | `address` (1–100 chars) or `latitude` + `longitude` (aliases `lat`, `lon`, `lng`) | `readOnlyHint: true`, `openWorldHint: true` |
| `fema_dataframe_query` | Query staged OpenFEMA records with read-only SQL. | `canvas_id`, `sql` (legacy alias `query`) | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false` |
| `fema_dataframe_describe` | List tables, column types, and staged row counts for a FEMA canvas. Use before `fema_dataframe_query` to discover the schema. | `canvas_id` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false` |
| `fema_dataframe_drop` | Remove one staged table or view when `FEMA_ENABLE_CANVAS_DROP=true`. | `canvas_id`, `table_name` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: false` |
| `fema_query_dataset` | Run an OData query at the catalog version of an OpenFEMA dataset. Request SQL staging on first-page overflow with `stage: true` or an existing `canvas_id`. | `dataset`, `filter`, `select`, `orderby`, `limit` (alias `top`), `offset`, `stage`, `canvas_id` | `readOnlyHint: true`, `openWorldHint: true` |

### Error Contracts

Domain failures each definition declares in `errors[]` (baseline codes — `InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError` — also bubble undeclared). Input-schema rejections — a missing required field, an out-of-range `limit`, a `date_from` that is not a `YYYY-MM-DD` calendar date — never reach a handler: they arrive as the framework's `invalid_arguments` reason with code `InvalidParams` and are not listed here. A check a caller is expected to recover from — a reversed range, a malformed `county_code` — runs in the handler instead, so its declared reason and recovery reach the wire; a schema-level check would make that entry unreachable.

Paging past the end is never an error. The four curated searches and `fema_query_dataset` return an empty page with totals and a `notice` naming the last valid offset when the total is nonzero. A zero-match search instead returns empty arrays, zero totals, and guidance based on supplied filters, at any offset, without a next offset or last-valid-offset claim. Identifier-only assistance calls suggest checking programs with `fema_get_disaster`; the generic query suggests checking field names and filter syntax. NFIP acquires no canvas for either empty case. None of these searches declares `no_results`.

An NFIP search by `county` or `county_code` starts one parallel count-only exchange for `countyCode eq null`, using the same state, year bounds and optional flood event, `$top=1`, `$select=countyCode`, and `$inlinecount=allpages`. It has no retries and a two-second deadline covering the response body. The primary read's completion snapshots the count and aborts unfinished coverage work, before canvas work starts. A positive count discloses coverage for those filters and a qualified ZIP workaround, never a county or ZIP allocation; zero adds nothing. Failed or unfinished coverage is disclosed as unchecked. Cancellation still rejects, programmer faults still fail, and all coverage text composes with empty, paging, budget, and canvas notices.

Every row-returning tool holds a page to 100,000 characters of rows on each surface (`src/mcp-server/tools/response-budget.ts`), charging each row the larger of its JSON and the text `format()` renders for it, plus a separator. A page is cut only between whole rows and always holds at least one. `fema_query_dataset`, `fema_get_public_assistance`, `fema_get_housing_assistance`, `fema_search_disasters`, and `fema_search_nfip` add `next_offset` (`offset` plus the rows returned) whenever matching rows remain, with a `notice` naming it and saying whether the budget or `limit` ended the page; housing cuts owners and renters at one row count, so one `offset` continues both. `fema_search_nfip` keeps its own measure (claim JSON) and its notice wording, and sets `next_offset` after a spill as well. `fema_dataframe_query`, which takes no offset, sets `truncated` and `shown` on a budget cut, and `cap` only when the canvas row limit applied; its notice says to advance the query's `OFFSET` by `shown` under an `ORDER BY`, lowering any `LIMIT` by the same amount so the pages stay inside the rows that `LIMIT` selected.

`fema_search_disasters` pages declarations within the most recent 10,000 designated-area rows. When more rows match, it drops every row dated on the window's oldest day: all rows of a declaration share one `declarationDate`, so each returned declaration is complete, and the window is exactly the matches dated after that day. The response sets `truncated: true`, `format()` and the trailer word the declaration totals as lower bounds, and the `notice` names `date_to=<that day>` (inclusive through `23:59:59.999Z`), which continues with no gap or overlap. `next_offset` pages within that window. On an empty page past the end, that notice and the last-valid-offset sentence compose into one `notice`.

With `county` set, `fema_search_disasters` reads the page's full area rows in a second request (`disasterNumber in (…)`, paged past 10,000 rows) so `designated_area_count` and the program flags describe the whole declaration, while the matched rows supply `matched_areas` and `total_area_rows`. The read covers every declaration `limit` selects and runs before the budget cut, because the corrected counts and flags change what each declaration costs. A full page of 1,000 four-digit disaster numbers is one ~7,200-character URL; the list splits into more requests only past 7,500 encoded characters. The main search and this read share one 50-second budget, which bounds the main request too, and the first page of the read to fail aborts the pages in flight beside it. The read is a best-effort correction: when it fails or the budget is spent, the response keeps the matched-area values, sets `area_totals_unavailable: true`, and its `notice` names the cause in caller terms (a timeout inside the budget, an HTTP 429, another HTTP status, or no usable response — never service internals or the request URL); a cancelled request still ends as cancelled.

Every `fema_dataframe_query` reason but `canvas_unavailable` is thrown by the framework's canvas — `acquire()`, the SQL gate, or the DuckDB engine — and arrives with the framework's own recovery hint, which a declared `recovery` never replaces. The tool declares them, marked `thrownBy: 'service'`, so `tools/list` advertises what the call can return; it does not catch and re-raise them.

`sql` follows the DataCanvas input convention. Declaring `query` as an alias keeps existing calls on the same SQL gate. Five other tools declare `inputAliases` for unambiguous parameter names without altering `tools/list`: `fema_query_dataset` (`top` → `limit`), `fema_search_disasters` (`declaration_date_from`/`start_date` → `date_from`, `declaration_date_to`/`end_date` → `date_to`), `fema_search_nfip` (`zip` → `zip_code`), `fema_get_housing_assistance` (`zip` → `zip_code`), and `fema_get_flood_zone` (`lat` → `latitude`, `lon`/`lng` → `longitude`). Case and separator variants of advertised keys and declared aliases (such as `Query`, `QUERY`, `q-uery`, `TOP`, `Zip`, `startDate`, and `Lat`/`LNG`) repair to their canonical target when unambiguous; advertised keys take precedence over aliases. Passing an alias beside its target (or two aliases for the same target) fails argument validation with an alias-conflict recovery hint. DuckDB 2 raises `sql_execution_error` on integer `//` or `%` by zero. Wrap either expression in `TRY` to retain the previous NULL result.

| Definition | `reason` | Code | When |
|:-----|:---------|:-----|:-----|
| Six OpenFEMA tools and `fema://disaster/{disasterNumber}` | `retry_deadline_exceeded` | `Timeout` | A required data read exhausts the retry deadline. The error names OpenFEMA and the dataset and carries recovery guidance. HTTP timeout responses retain their status and retry metadata. Catalog failures use `catalog_unavailable`. |
| `fema_search_disasters` | `invalid_state` | `ValidationError` | `state` is not a valid 2-letter US state/territory code |
| `fema_search_disasters` | `invalid_range` | `ValidationError` | `date_from` is later than `date_to`; fails before any request. Equal dates select one day |
| `fema_search_disasters` | `request_too_long` | `ValidationError` | A `title`, `incident_type`, or `county` value long enough to push the request URL past the roughly 8,900 characters OpenFEMA's CDN accepts |
| `fema_get_disaster` | `not_found` | `NotFound` | No declaration has the number; a number above 32767 (OpenFEMA's Int16 limit) fails before any request |
| `fema_get_public_assistance` / `fema_get_housing_assistance` / `fema_query_dataset` | `canvas_not_found` | `NotFound` | A staging call refers to a canvas that has expired or does not exist. Omit `canvas_id` for a fresh canvas. On `fema_query_dataset`, also set `stage: true`. |
| `fema_get_public_assistance` | `invalid_state` | `ValidationError` | `state` is not a valid 2-letter US state/territory code |
| `fema_get_public_assistance` | `missing_filter` | `ValidationError` | Neither `disaster_number` nor `state` was provided |
| `fema_get_public_assistance` | `not_found` | `NotFound` | `disaster_number` is above 32767 — fails before any request, with `fema_get_disaster`'s recovery |
| `fema_get_public_assistance` | `request_too_long` | `ValidationError` | A `county` value long enough to push the request URL past the roughly 8,900 characters OpenFEMA's CDN accepts |
| `fema_get_housing_assistance` | `invalid_state` | `ValidationError` | `state` is not a valid 2-letter US state/territory code |
| `fema_get_housing_assistance` | `not_found` | `NotFound` | `disaster_number` is above 32767 — fails before either dataset is fetched, with `fema_get_disaster`'s recovery |
| `fema_get_housing_assistance` | `request_too_long` | `ValidationError` | A `county` value long enough to push the request URL past the roughly 8,900 characters OpenFEMA's CDN accepts |
| `fema_search_nfip` | `invalid_state` | `ValidationError` | `state` is not a valid 2-letter US state/territory code |
| `fema_search_nfip` | `unknown_county` | `ValidationError` | The name or type has no county-level match in the state’s declaration snapshot. Lists up to 5 deterministic close matches (`Name (code)`) in the state when any qualify. |
| `fema_search_nfip` | `ambiguous_county` | `ValidationError` | Multiple codes match. The error lists the names and codes. |
| `fema_search_nfip` | `conflicting_county_filters` | `ValidationError` | Both `county` and `county_code` are nonblank. |
| `fema_search_nfip` | `invalid_county_code` | `ValidationError` | `county_code`, trimmed, is not 1–5 digits, or is a 1–3-digit county part for a state with no FIPS code (FM, MH, PW); fails before any request |
| `fema_search_nfip` | `invalid_range` | `ValidationError` | `year_from` is later than `year_to`; fails before any request. Equal years select one year |
| `fema_get_flood_zone` | `missing_location` | `ValidationError` | Neither `address` nor both `latitude` and `longitude` were supplied (including partial coordinate pairs); fails before any request |
| `fema_get_flood_zone` | `conflicting_location` | `ValidationError` | `address` was combined with `latitude` or `longitude`; fails before any request |
| `fema_get_flood_zone` | `address_not_found` | `NotFound` | The U.S. Census Geocoder returned zero matches for `address` (such as a PO Box or unrecognized street) |
| `fema_get_flood_zone` | `ambiguous_address` | `ValidationError` | The U.S. Census Geocoder returned multiple distinct matches; lists up to five `matchedAddress` candidates rather than guessing index 0 |
| `fema_get_flood_zone` | `retry_deadline_exceeded` | `Timeout` | Census Geocoder and/or FEMA NFHL `identify` exhausted the shared `FEMA_REQUEST_TIMEOUT_MS` budget (retryable) |
| `fema_dataframe_query` | `canvas_unavailable` | `ServiceUnavailable` | DataCanvas is disabled on this deployment (`CANVAS_PROVIDER_TYPE` is not `duckdb`) |
| `fema_dataframe_query` | `canvas_not_found` | `NotFound` | `canvas_id` names no active canvas session |
| `fema_dataframe_query` | `missing_table` | `NotFound` | The SELECT names a table not staged on the canvas — misspelled, dropped, or expired |
| `fema_dataframe_query` | `invalid_sql` | `ValidationError` | A SELECT fails to prepare: an unknown column, function, or type, or an invalid expression |
| `fema_dataframe_query` | `non_select_statement` | `ValidationError` | An unsupported statement (DDL, DML, `COPY`, `PRAGMA`, `EXPLAIN`, `ATTACH`), or SQL that does not parse |
| `fema_dataframe_query` | `multi_statement` | `ValidationError` | More than one SQL statement |
| `fema_dataframe_query` | `denied_function` | `ValidationError` | A file reader, an engine-setting reader (`current_setting`), or `query()`/`query_table()` over anything but one literal SELECT |
| `fema_dataframe_query` | `plan_operator_not_allowed` | `ValidationError` | A plan operator outside the read-only allowlist, such as a system catalog scan |
| `fema_dataframe_query` | `sql_read_only` | `ValidationError` | The statement names a file, such as a quoted file path in `FROM` |
| `fema_dataframe_query` | `sql_execution_error` | `ValidationError` | The SELECT fails while converting or calculating values in the staged data |
| `fema_dataframe_describe` | `canvas_unavailable` | `ServiceUnavailable` | DataCanvas is disabled on this deployment |
| `fema_dataframe_describe` | `canvas_not_found` | `NotFound` | `canvas_id` names no active canvas session |
| `fema_dataframe_drop` | `canvas_unavailable` | `ServiceUnavailable` | DataCanvas is disabled on this deployment |
| `fema_dataframe_drop` | `canvas_not_found` | `NotFound` | `canvas_id` names no active canvas session |
| `fema_query_dataset` | `unknown_dataset` | `NotFound` | The dataset name is not in the OpenFEMA dataset catalog (no data request is made); a case-only mismatch names the catalog spelling |
| `fema_query_dataset` | `dataset_not_served` | `NotFound` | A catalog entry returns an HTML 404 or a retired version reports a positive count but no records within range. `HazardMitigationAssistanceProjects` v4 historically returned the latter after 2026-10-15. Once a name leaves the catalog it returns `unknown_dataset`. Retirement guidance names the replacement dataset when the linked page resolves in the catalog, otherwise the replacement page if available. Pinned convenience datasets retain `unknown_dataset` on a missing endpoint. |
| `fema_query_dataset` | `catalog_unavailable` | `ServiceUnavailable` | The dataset catalog could not be read and no earlier copy is cached — retryable |
| `fema_query_dataset` | `invalid_filter` | `ValidationError` | OpenFEMA 400 with `type: "$filter criteria error"` (unknown field, wrong value type, out-of-range integer, a quoted value that is not a date or GUID), or an untyped parser error when `filter` was the only expression sent. Unknown-field errors include sorted top-level keys from a 1-row sample in the message and `data.availableFields` (excluding the rejected name and adding a `limit: 1` shape-inspection hint when a sampled key is rejected; preserving single-quote guidance). |
| `fema_query_dataset` | `invalid_select` | `ValidationError` | OpenFEMA 400 with `type: "$select criteria error"`, or an untyped parser error when `select` was the only expression sent. Unknown-field errors include sorted top-level keys from a 1-row sample in the message and `data.availableFields` (excluding the rejected name and adding a `limit: 1` shape-inspection hint when a sampled key is rejected). |
| `fema_query_dataset` | `invalid_orderby` | `ValidationError` | OpenFEMA 400 with `type: "$orderby criteria error"`, or an untyped parser error when `orderby` was the only expression sent. Unknown-field errors include sorted top-level keys from a 1-row sample in the message and `data.availableFields` (excluding the rejected name and adding a `limit: 1` shape-inspection hint when a sampled key is rejected). |
| `fema_query_dataset` | `invalid_odata_syntax` | `ValidationError` | Untyped parser error (`{"name":"Error","message":"Fail at 0"}`) with several expressions sent — OpenFEMA does not say which failed |
| `fema_query_dataset` | `request_too_long` | `ValidationError` | The CDN answers a request URL longer than about 8,900 characters with an HTML 400 before OpenFEMA sees it; the service reads an HTML 400 for a URL over 8,000 characters as this, never as a missing endpoint |
| `fema_query_dataset` | `filter_too_complex` | `ValidationError` | OpenFEMA 400 `OF_OQP_000` "maximum nesting depth of 100 exceeded" — every `and`/`or` and parenthesized group adds a level, so about 90 chained comparisons is the most one filter holds; `field in (…)` takes a value list in one level |
| `fema://disaster/{disasterNumber}` | `not_found` | `NotFound` | The number is malformed (anything but digits), outside 1–32767 — neither reaches OpenFEMA — or matches no declaration; resource errors carry the reason and recovery on the JSON-RPC `error.data` |

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `fema://disaster/{disasterNumber}` | Summary from up to 500 designated-area rows — title, state, incident type, programs, incident period, with totals and partial-coverage disclosure when capped. | No; use `fema_query_dataset` for full rows |

### Prompts

None — data-oriented server, no recurring workflow templates needed.

---

## Overview

OpenFEMA is FEMA's open-data API: every federal disaster declaration since 1953, public-assistance grant records, National Flood Insurance Program (NFIP) claims and policies, and individual-assistance housing data. Keyless, dozens of datasets, one shared OData-style query interface.

This server fills the gap in the fleet's disaster coverage: `reliefweb` covers international humanitarian events; `earthquake`/`usgs-water` cover hazard monitoring — but nothing tracks the **US federal disaster apparatus**: which disasters were declared, where federal money went, and the flood-insurance record. FEMA is the authoritative US source.

**Audience:** Journalists, researchers, emergency planners, insurance/risk analysts, residents checking local disaster history.

---

## Requirements

- No API key. OpenFEMA is keyless and public.
- Read-only access. No write operations exist in the API.
- Disaster number is the join key across datasets: declaration → PA projects → housing assistance.
- NFIP Claims (~2.7M rows) must never be fetched unbounded. Requires at minimum a `state` filter, caps at a per-request limit, and spills analytical result sets to DataCanvas.
- Query NFIP policies through `fema_query_dataset`. A ZIP filter is optional. Narrow broad reads by geography and date to reduce timeouts.
- `$inlinecount=allpages` is required to get actual total counts; without it `metadata.count` is 0. The service layer reads `metadata.count` — it is present on every page, including an empty page past the end, which is how paging past the end is told apart from an empty match.
- The `$` OData param prefix must be URL-encoded as `%24` — Akamai's Drupal layer at fema.gov rejects dollar-sign params in GET query strings unless percent-encoded.
- 400 errors return JSON: `{"error":[{"name":"...", "code":"OF_OQP_002", "type":"$filter criteria error", "message":"..."}]}`. `type` names the failing clause (`$filter`, `$select`, `$orderby`); raw parser errors carry neither `code` nor `type` (`{"error":[{"name":"Error","message":"Fail at 0"}]}`).
- Each dataset is served at its own API version (`/api/open/v1`–`/v4`); a wrong version returns the HTML 404 page. The `OpenFemaDataSets` v1 catalog lists every dataset's `version` and `webService` URL.
- 404 for unknown dataset names returns an HTML Drupal error page (not JSON — detect by Content-Type).
- A request URL past about 8,900 characters gets the CDN's own HTML 400 ("Bad Request", `server: AkamaiGHost`) at any endpoint, an unknown or unserved one included; below that length an unknown or unserved endpoint answers 404 (measured 2026-10-16: refused between 8,909 and 8,912 characters, the cutoff moving with the request's headers).
- A `$filter` nested more than 100 levels deep returns JSON 400 `OF_OQP_000`, `type: "Unknown error"`, "Query too complex - maximum nesting depth of 100 exceeded". An `or` chain of 93 comparisons passes and 94 fails; each enclosing `and` operand and parenthesized group costs one more level (measured 2026-10-16).
- String functions (`substringof`, `startswith`, `endswith`, `contains`) are case-sensitive, and OpenFEMA has no case-folding function — `tolower`/`toupper` return HTTP 400.
- `DisasterDeclarationsSummaries` returns one row per designated area per disaster, not one row per disaster. Grouping or `disasterNumber` filtering is needed to work at the declaration level. A filter on `designatedArea` returns only the matching areas' rows, and program flags differ by area (12 of DR-4332's 53 areas carry PA and HM without IHP), so declaration-level counts and flags need the declaration's full rows. `disasterNumber in (…)` accepts a 1,000-number list in one request (7,230-character URL, ~1.2 s for 10,000 rows; measured 2026-10-16, highest disaster number 5678).
- For `NfipPolicies`, use `propertyState`, `reportedZipCode`, and `startswith(censusGeoid,'37021')` for five-digit county FIPS. A prefix filter excludes records missing a GEOID.
- NFIP Claims uses `countyCode` (camelCase) in the OData filter. Either `county` or `county_code` supplies the five-digit value. The dataset stores only 5-digit state+county codes, so any other form matches nothing; 3 claims nationally carry a code whose state prefix disagrees with `state` (TX `22029`, MN `46109`; measured 2026-10-16), which is why such a code is sent rather than rejected.
- `declaration_type` is a 3-value enum (`DR`, `EM`, `FM`) — constrain with `z.enum(['DR', 'EM', 'FM'])` not a free string.
- `year_from` / `year_to` for NFIP are integer years (e.g. `2020`) that map to OData `yearOfLoss ge 2020` — constrain with `z.number().int()`.
- Housing Assistance datasets include `city` alongside `county` and `zipCode` — include in output schema for geocoding/display use.

---

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `OpenFemaService` | OpenFEMA REST API (`https://www.fema.gov/api/open/v<N>/`, version per dataset) | All OpenFEMA tools and `fema://disaster/{disasterNumber}` |
| `DrcService` | FEMA DRC ArcGIS MapServer Layer 0 (`https://gis.fema.gov/arcgis/rest/services/FEMA/DRC/MapServer/0/query`) with 10-minute `BoundedCache` (`fema_drc_open_centers`) | `fema_get_disaster` (when `ia_declared` is true) |
| `NfhlService` | FEMA NFHL ArcGIS MapServer `identify` (`layers=all:1,3,22,28`) and U.S. Census Geocoder `onelineaddress` (`Public_AR_Current`) | `fema_get_flood_zone` |
| `CanvasService` (framework) | DuckDB via `core.canvas` | `fema_get_public_assistance`, `fema_get_housing_assistance`, `fema_search_nfip`, `fema_query_dataset`, `fema_dataframe_query`, `fema_dataframe_describe`, `fema_dataframe_drop` |

`OpenFemaService` encapsulates the `%24`-encoded OData parameter building, pagination, error-shape detection (JSON 400 vs HTML 404), and retry logic. The convenience fetchers pin their entity and version (`DisasterDeclarationsSummaries` v2, `PublicAssistanceFundedProjectsDetails` v2, `HousingAssistanceOwners`/`Renters` v2, `NfipClaims` v3); `fetchDataset` (used by `fema_query_dataset`) resolves the version from the catalog.

**Catalog cache.** One request to `v1/OpenFemaDataSets?$select=name,version,webService,dataDictionary&$top=1000`, keyed on both the `webService` path segment and the catalog `name`, highest listed version per key, plus a `catalogNames` map back to each entry's canonical catalog `name`. OpenFEMA serves both: `OpenFemaDataSetFields` and `DataSetFields` (its catalog `name`). `OpenFemaDataSets` itself resolves at v1 and maps to catalog name `DataSets`. The map lives in-process for 6 hours; concurrent callers share one in-flight refresh; a refresh is a single attempt with no retries. A failed refresh keeps serving the previous map and tries again after 5 minutes; with no map yet, the call fails `catalog_unavailable` and the next call tries again. On unknown-field `fema_query_dataset` 400s (`OF_OQP_001`/`002`/`003`), the service runs one non-retried sample fetch against `/v<version>/<dataset>?%24top=1` (omitting `$inlinecount`, capped at 2,000 ms and the remaining call budget, skipped when `remainingMs <= 1`) and reads sorted non-empty top-level keys from `rows[0]`, caching settled lists per `(catalogName, version)` inside the catalog entry for the same 6-hour TTL without sharing caller `AbortSignal`s. Each error excludes its own just-rejected field name case-exactly without mutating the cache, appends a `limit: 1` shape-inspection hint when a sampled key was rejected (for example, `orderby: "info desc"` on `IpawsArchivedAlerts`), and falls back to the base error without `availableFields` when empty or unavailable; non-unknown-field 400s send zero lookups and caller cancellation always rejects. Sample rows replace `OpenFemaDataSetFields` because `DataSetFields` lists unqueryable nested/non-dotted names (`IpawsArchivedAlerts.{info.*,eventCode,references}`, `DataSets.{accessURL,datasetSize,format}`) and omits valid top-level keys (`DataSets.distribution`, `DataSetFields.srid`) with no metadata flag distinguishing them reliably across all datasets.

---

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `CANVAS_PROVIDER_TYPE` | No | DataCanvas for staged OpenFEMA records. Set `duckdb` (default) or `none`. After loading `.env`, `src/index.ts` sets `duckdb` when the variable is unset, blank, or an unsubstituted `${…}` placeholder. With `none`, the assistance and NFIP tools serve inline pages; the Claude Desktop bundle (`manifest.json`) pins `none` because it ships without DuckDB's native bindings. |
| `FEMA_BASE_URL` | No | Override the API root (default: `https://www.fema.gov/api/open`); each dataset's `/v<N>` is appended per request, and a trailing `/v<N>` on the override is dropped. Useful for test environments. |
| `FEMA_REQUEST_TIMEOUT_MS` | No | Per-read time budget in milliseconds, including retries (default 30000). A shorter remaining tool deadline takes precedence. |

---

## Implementation Order

1. **Config and service setup** — `src/config/server-config.ts`, `OpenFemaService` with OData param builder, response parser, error classifier, and retry wrapper.
2. **`fema_search_disasters`** — primary tool over `DisasterDeclarationsSummaries`. Groups or presents per-area rows.
3. **`fema_get_disaster`** — single disaster by number, up to 1,000 designated areas with completeness disclosure.
4. **`fema_get_public_assistance`** — `PublicAssistanceFundedProjectsDetails` by disaster number or state.
5. **`fema_get_housing_assistance`** — `HousingAssistanceOwners` + `HousingAssistanceRenters` by disaster number, merged under `type` param.
6. **`fema_search_nfip`** + **`fema_dataframe_describe`** + **`fema_dataframe_query`** — NFIP Claims with spillover, canvas wiring.
7. **`fema_query_dataset`** — generic escape hatch.
8. **`fema://disaster/{disasterNumber}` resource** — reads a lightweight declaration summary by number.

Each step is independently testable via the mock service pattern.

---

## Domain Mapping

| Noun | Dataset | Key Fields | Record Scale |
|:-----|:--------|:-----------|:-------------|
| Disaster Declaration | `DisasterDeclarationsSummaries` | `disasterNumber`, `declarationTitle`, `state`, `incidentType`, `declarationType`, `declarationDate`, `lastIAFilingDate`, `iaProgramDeclared`, `ihProgramDeclared`, `paProgramDeclared`, `hmProgramDeclared`, `incidentBeginDate`, `incidentEndDate`, `designatedArea`, `fipsStateCode`, `fipsCountyCode` | ~70K rows (1 per designated area) |
| Open Disaster Recovery Center | FEMA DRC ArcGIS MapServer Layer 0 | `drc_id`, `drc_name`, `drc_type_desc`/`drc_type_cd`, `primary_disaster`, `secondary_disaster`, address/coords, `status`, daily `*_open_tm`/`*_close_tm` hours, epoch-ms dates, `notes`, `last_report_date` | ~20–50 open nationwide (hourly snapshot) |
| NFHL Flood Hazard Zone | FEMA NFHL ArcGIS MapServer Layers 1, 3, 22, 28 + Census Geocoder | Layer 28 (`FLD_ZONE`, `ZONE_SUBTY`, `SFHA_TF`, `STATIC_BFE`, `V_DATUM`, `DEPTH`, `LEN_UNIT`, `VELOCITY`, `VEL_UNIT`, `DFIRM_ID`), Layer 3 (`FIRM_PAN`, `EFF_DATE`), Layer 1 (`CASE_NO`, `EFF_DATE`, `STATUS`), Layer 22 (`CID`, `POL_NAME1`–`POL_NAME3`, `ANI_TF`) | Point-in-polygon spatial query |
| Disaster funding | `FemaWebDisasterSummaries` | `disasterNumber`, IA/IHP approval counts and amounts, PA/HMGP obligations, IA/PA load dates | One summary per reported disaster |
| PA applicant | `PublicAssistanceApplicants` | `disasterNumber`, `applicantId`, `applicantName` | Joined on the disaster and applicant pair |
| PA Project | `PublicAssistanceFundedProjectsDetails` | `disasterNumber`, `pwNumber`, `applicantId`, `applicationTitle`, `damageCategoryCode`, `damageCategoryDescrip`, `projectAmount`, `federalShareObligated`, `totalObligated`, `county`, `countyCode`, `stateAbbreviation`, `stateNumberCode`, `projectStatus`, `projectSize`, `projectProcessStep`, `firstObligationDate`, `lastObligationDate`, `mitigationAmount` | ~1K/disaster |
| Housing Assistance (Owner) | `HousingAssistanceOwners` | `disasterNumber`, `state`, `county`, `city`, `zipCode`, `validRegistrations`, `totalInspected`, `totalDamage`, `averageFemaInspectedDamage`, `noFemaInspectedDamage`, `approvedForFemaAssistance`, `totalApprovedIhpAmount`, `repairReplaceAmount`, `rentalAmount`, `otherNeedsAmount`, `totalMaxGrants` | ~1K/disaster |
| Housing Assistance (Renter) | `HousingAssistanceRenters` | `disasterNumber`, `state`, `county`, `city`, `zipCode`, `validRegistrations`, `totalInspected`, `totalInspectedWithNoDamage`, `totalWithModerateDamage`, `totalWithMajorDamage`, `totalWithSubstantialDamage`, `approvedForFemaAssistance`, `totalApprovedIhpAmount`, `repairReplaceAmount`, `rentalAmount`, `otherNeedsAmount`, `totalMaxGrants` — no dollar damage fields (`totalDamage`, `averageFemaInspectedDamage`, `noFemaInspectedDamage` are owner-only); the degree counts are registrations and can exceed `totalInspected` | ~1K/disaster |
| NFIP Claim | `NfipClaims` (v3) | `state`, `countyCode`, `reportedZipCode`, `dateOfLoss`, `yearOfLoss`, `amountPaidOnBuildingClaim`, `amountPaidOnContentsClaim`, `buildingDamageAmount`, `contentsDamageAmount`, `ratedFloodZone`, `causeOfDamage`, `occupancyType`, `floodEvent` | ~2.7M rows total |
| NFIP Policy | `NfipPolicies` (v3) | `propertyState`, `reportedZipCode`, `censusGeoid`, `ratedFloodZone`, `policyEffectiveDate`, `policyTerminationDate`, `totalBuildingInsuranceCoverage`, `totalContentsInsuranceCoverage`, `totalInsurancePremiumOfThePolicy`, `policyCount` | Very large (~millions) |

---

## Workflow Analysis

**`fema_search_nfip` — NFIP claims with analytical spillover**

| # | Call | Purpose | Condition |
|:--|:-----|:--------|:----------|
| 1 | `GET v3/NfipClaims?$filter=...&$select=<claim fields>&$orderby=dateOfLoss desc,id&$top=N&$skip=M&$inlinecount=allpages` | Fetch one ordered page of claims: `$skip=offset`, `$top=limit` (bounded by the smallest possible row charge) without canvas or at an `offset` above 0; `$skip=0`, `$top=5000` with canvas at `offset` 0 | always |
| 2 | Measure the page against the 100,000-character budget | Canvas enabled at `offset` 0: a match that is whole in the first page and fits returns its first `limit` claims with no canvas | always |
| 3 | `canvas.acquire()` + `spillover(first page + later pages)` | Stage the match (up to 50,000 rows) in a DuckDB canvas table | canvas enabled, `offset` 0, and the first page proves the match overflows the budget |
| 4 | Return the inline page, plus `canvas_id`/`canvas_table`/`staged_count` when staged | Agent sees a compact page; the canvas holds the rest for SQL | always |

The tool builds the `$filter` expression from `state`, the code resolved from `county` or supplied in `county_code`, `zip_code`, an exact-case `flood_event`, and the loss-year range. `state` is required — an unfiltered NFIP Claims fetch is 2.7M rows. `total_count` is OpenFEMA's `$inlinecount`, on every path. `next_offset` names the next inline page whenever claims remain past this one, after a spill too. One `notice` covers the response: the offset to continue from when an unstaged page left claims out, the last valid offset when `offset` is past the end, or, after a spill, the canvas table with `fema_dataframe_describe` and then `fema_dataframe_query` (rows past the inline claims are read from the table). A minted canvas is dropped when staging fails or the request is aborted; a caller-supplied `canvas_id` is never dropped.

---

## Design Decisions

**One tool per dataset group, not one per dataset.** `HousingAssistanceOwners` and `HousingAssistanceRenters` are structurally similar and always queried together for a disaster. A single `fema_get_housing_assistance` with a `type` param (owners/renters/both) is cleaner than two separate tools. Same logic would apply to merging IA sub-datasets.

**IA includes both upstream programs and surfaces the filing deadline.** Declaration and per-area IA flags OR legacy `iaProgramDeclared` with `ihProgramDeclared`, then OR across the applicable rows. This covers older IA-only declarations without losing modern IHP-only declarations; IA designation does not establish housing-dataset coverage. `fema_get_disaster` and `fema_search_disasters` include `lastIAFilingDate` in their existing `$select` lists (including `AREA_TOTALS_SELECT`, zero extra requests) and emit `ia_application_deadline` once per declaration using OpenFEMA's verbatim ISO 8601 timestamp when `ia_declared` is true, explicit `null` (`Not published (does not mean applications are closed)` on `content[]`) when IA is declared with no published date, and omitted when `ia_declared` is false. County-filtered search resolves the deadline after `tryReadAreaTotals` and before `rowsWithinBudget`; `fema://disaster/{disasterNumber}` stays unchanged. Detail and resource reads retain their fetched-row completeness limits.

**Open Disaster Recovery Centers ride `fema_get_disaster` via a 10-minute snapshot cache.** Rather than adding a separate tool that repeats `disaster_number` or issuing per-disaster ArcGIS queries on every call, `DrcService` caches FEMA's hourly Layer 0 open-centers snapshot (~21 centers, ~26 KB) in a `BoundedCache` (`fema_drc_open_centers`, 10-minute TTL) indexed by both `primary_disaster` and `secondary_disaster`. On `exceededTransferLimit: true`, an overflow marker is cached for the TTL and calls fall back to `primary_disaster=<N> OR secondary_disaster=<N>` per disaster so repeat calls never re-fetch the truncated snapshot. `fema_get_disaster` gates the read strictly on `ia_declared === true` (zero ArcGIS requests for non-IA or `not_found`), degrades operational/HTTP-200-error/timeout/malformed failures into a composed notice while propagating cancellation and programmer/`InternalError` faults, preserves non-blank `notes` verbatim (selecting lossless `requiresJson` fallback for multiline or edge-spaced notes), and appends a travel-confirmation notice whenever centers are returned.

**`fema_get_flood_zone` queries NFHL in one call and refuses ambiguous addresses.** Coordinate calls make one NFHL `identify` request (`layers=all:1,3,22,28`, omitting redundant Layer 0) and address calls make two (Census Geocoder `onelineaddress` `Public_AR_Current` + NFHL) under one shared `FEMA_REQUEST_TIMEOUT_MS` budget with `withRetry` + `fetchWithTimeout` and explicit HTTP 200 `{ error }` checking. Input is a flat `z.object` with `inputAliases` (`lat`, `lon`, `lng`) rather than a root `discriminatedUnion` for MCP SDK compatibility, enforcing Census's 100-character address cap before fetching and failing multi-match geocoder responses with `ambiguous_address` (up to 5 candidates) instead of guessing match 0. `mapped` keys strictly on Layer 28 presence (open water and `ANI_TF='T'` points can return Layer 3/22 rows without Layer 28), layers 1/3/22 join on Layer 28's `DFIRM_ID` preferring printed Layer 3 panels and active (`Effective`/`Revalidated`) LOMRs only, and exact `-9999`/`Null`/`NP`/blank sentinels are dropped while preserving negative below-sea-level BFEs.

**Titles filter upstream before declaration grouping.** Search trims and uppercases `title` for the stored uppercase declaration titles, escapes it as an OData literal, and uses `substringof`. A blank adds no clause. This reuses existing paging and area aggregation without another request; substring matches such as HARVEYTOWN FIRE remain visible rather than claiming a storm identity.

**NFIP policies use the generic query.** Policy analysis needs dates, coverage and geography fields that differ from those for claims. `NfipPolicies` has no `countyCode`. Use `policyEffectiveDate le` and `policyTerminationDate gt` with the same quoted timestamp to select the coverage interval. Check `policyCount` before interpreting a row count as the number of policies.

**`DisasterDeclarationsSummaries` returns one row per designated area.** A single declaration for a state yields dozens of rows. Search returns deduplicated declaration summaries; `fema_get_disaster` reads at most 1,000 rows, and the disaster resource reads at most 500. Both preserve fetched `designated_area_count` and OR program flags across fetched rows. When the upstream count exceeds those rows, additive `areas_truncated`, `total_designated_area_count`, and a notice disclose partial program evidence and direct callers to `fema_query_dataset`; false flags or an empty program list cannot establish absence across unfetched rows. The detail tool also reads `FemaWebDisasterSummaries` in parallel. A missing or unavailable summary leaves the declaration available and carries a notice. A summary row retains null amounts and load dates. A `county` search separately reads the returned page's full rows and reports matching areas in `matched_areas`, so its declaration counts and flags retain their meaning.

**Stage assistance on first-page overflow.** County and applicant breakdowns need all matching projects, and ZIP-level housing totals require separate owner and renter records. At offset zero, stage one PA table or one table per nonempty selected housing dataset if the match exceeds the inline page. Each table has its own 50,000-row cap. Keep the inline page, counts, and continuation available when optional staging fails. Reusing a canvas lets callers join datasets after aggregating them to a common geography.

**Inline pages are bounded by characters, not rows.** A `limit` cannot bound a response: rows range from tens of characters to kilobytes (a 10,000-row `fema_query_dataset` page with no `select` measured 18 MB), so every row-returning tool cuts its page at 100,000 characters of rows, charging each row what the larger of its two surfaces costs, and reports the continuation as a plain `next_offset` beside the existing `offset` input. PA and housing `limit` rise to 10,000 to match `fema_query_dataset` and `fema_search_nfip`, since the budget, not the row count, is what keeps a page small; `fema_search_disasters` keeps 1,000, the most declarations whose numbers fit one follow-up URL. Rejected: smaller `limit` defaults (they still allow megabyte responses, and a row count does not bound wide rows), and separate owner and renter offsets for housing (two inputs that an aligned cut makes unnecessary).

**`fema_query_dataset` reads a page in chunks, not at `limit`.** Its records have no known size: an `IpawsArchivedAlerts` record runs to ~10,000 characters, so a `$top` of 10,000 read 95 MB and raised the process's RSS by ~580 MB to keep the 9 records that fit, on every page of a walk. The first read asks for at most 500 records (the default `limit` of 100 needs only one inline read); while the page is still under the budget and `limit`, up to two more reads ask for as many records as the remaining budget holds at the average charge read so far. Catalog wait, inline reads and staging share one 50-second deadline. Later reads are best-effort. When one fails, the page keeps what was read and `next_offset` continues from it. PA and housing cap `$top` by their smallest possible row instead, since their row shape is fixed.

**Stage generic matches on request.** A one-row schema check should not wait for an entire match. Request staging with `stage: true` or an existing `canvas_id`. The ID requests reuse even when `stage` is false. With a canvas enabled, offset zero and `0 < returned_count < total_count`, stage up to 50,000 rows on request or offer staging in the preview notice. Keep the caller's projection and ordering. Up to 5,000 rows fit in one staging read, avoiding a costly sort. Larger matches need an ordered, distinct `id` to break ties across reads. Omit that internal field from a projection that did not request it. Count changes, short reads or unsafe paging leave the inline page available with a notice. A live dataset can change even when counts agree.

Infer types across pages, replaying private temporary files for multi-page matches. Numbers use `DOUBLE`, booleans use `BOOLEAN`, and nested values use JSON text. Strings retain leading zeros. Mixed or all-null columns use `VARCHAR`. The response identifies each new table under `canvas_tables` and flags truncation above the cap. A failed stage rolls back its own additions.

**NFIP pages by `offset`; a canvas only for a match over the inline budget.** Every NFIP request orders by `dateOfLoss desc,id` (dates alone tie, up to 43 claims on one date in a county-year) and selects only the claim fields the tool returns. A match that fits the 100,000-character budget arrives whole in the first 5,000-row page, so the tool decides before acquiring anything: forcing a spill to page a few hundred rows would spend a DuckDB instance and a tenant canvas slot on data that fits inline, and canvas-disabled deployments need `offset` regardless. Both deployments bound inline pages by the same character budget. Only a call at `offset` 0 stages: a later offset reads just its own page, so paging through a staged match never drains it again or takes another canvas slot.

**Case-insensitive name filters resolve against a bundled vocabulary.** `name-matcher.ts` indexes declaration `designatedArea`, PA `county`, and retained historical names in a single `\0`-delimited scan index with span-mapped folding (stripping pre-existing combining marks before NFD normalization, lowercasing, and collapsing hyphens/en-dashes/em-dashes/minus signs with optional surrounding spaces to `-`). For county lookups only (isolated from `INCIDENT_TYPE_VOCABULARY`), `foldCountyNeedle` / `foldCountyWithSpans` also canonicalize word-initial `Saint`/`Saint.`/`St.`/`St ` → `st.` and `Sainte`/`Sainte.`/`Ste.`/`Ste ` → `ste.` and strip remaining `.`, `'`, `‘`, and `’` with tight spans, so callers typing `Mayagüez`, `Doña Ana`, `Yukon-Koyukuk`, `St Tammany Parish`, `Saint Johns County`, `Sault Ste Marie`, or `Prince George’s County` extract the exact stored UTF-16 substrings without broadening `Saint`/`St.`/`Ste.` into unrelated `Starr`/`West`/`Steuben`/`Custer` matches. Combining-mark-only and punctuation-only/orphaned-punctuation needles fold out and keep fixed fallbacks only. Incident types resolve against declaration `incidentType` values. Literal matches take precedence. A known plural with no literal match adds the singular spellings while keeping the original variants for newer data. Unknown types get a dated list of snapshot values only on a zero-match search. Each filter sends those spellings plus the input, lower, UPPER, and Title Case fallbacks as `or`-joined `substringof` clauses. This preserves substring semantics and upstream paging with no runtime lookup, including PA names such as `LaSalle Parish` and `Chugach REAA` that differ from declaration names. Search, PA, and housing share the matcher; housing applies its filter to both datasets before paging. Fixed variants alone miss stored mixed-case names; enumerating case permutations would exceed OpenFEMA's nesting limit.

Recognized terminal County, Parish, Borough, Census Area, and Municipio forms expand between plain and parenthesized spellings backed by the vocabulary, retaining original case fallbacks. Unknown names keep their prior exact/case behavior. The suffix stays attached to its name: `Harris County` matches `Harris (County)` without broadening to Harrison. Bare-name substring matching remains unchanged, and expansion adds no upstream request.

**Resolve NFIP names to one code.** A substring search could silently send another county's claims. The vocabulary build pairs county-level declaration names with state and county FIPS, excluding `000` and subcounty names that inherit a county code. The index retains historical codes. It compares the full name within a state, ignoring accents, whitespace, case, periods, apostrophes, dashes, and leading whole-word `Saint`/`Sainte` vs `St`/`Ste`, with an optional plain or parenthesized type. US Virgin Islands entries (`78010`, `78020`, `78030`) also register aliases without `Island` (`St. Croix`, `St. John`, `St. Thomas`), scoped to `VI` so non-VI `Island` counties stay distinct. Only distinct codes count toward ambiguity. On `unknown_county`, a deterministic state-scoped matcher strips non-`city` county-level suffixes and surfaces up to five close matches (`Name (code)`) by exact normalized base, prefix (length ≥ 4), or bounded Levenshtein distance (≤ 1 for length 4–6, ≤ 2 for length ≥ 7), omitting suggestions when none qualifies so subcounty cities such as `Jefferson City` never false-match. A successful name search reports `resolved_county_code` independently of the rows, including on empty, past-end and staged pages.

`bun run vocabulary:build` downloads both v2 name sources sequentially using OpenFEMA's documented `$allrecords=true`. PA selects only `county` with `county ne null`, covering every row that can contribute a county name and checking the returned count against that filtered total. A complete single response needs no PA sort or paging key; omitting both the sort and hashes reduces refresh time and download size. Both downloads must match their totals. Three transient-only attempts share each source's six-minute deadline; the run has an eight-minute deadline. Only after both sources validate does a formatted temporary file replace `name-vocabulary.ts` atomically. Snapshot tests re-derive the combined vocabulary's spelling bound, including derived declaration forms, to keep filters below OpenFEMA's 100-level nesting limit. The bulk-download parameter is documented in [FEMA's paging tutorial](https://github.com/FEMA/openfema-samples/blob/master/analysis-examples/API_Tutorial_Part_3_PagingToGetData.ipynb).

**`$inlinecount=allpages` on every data query.** Without it, `metadata.count` is 0 and the agent can't assess result completeness or tell paging past the end from an empty match. `buildODataQueryParts` sends it whenever `inlinecount !== false`; only the 1-row unknown-field sample lookup passes `inlinecount: false` to avoid counting rows on an error-enrichment probe.

**`fema_query_dataset` as the long-tail escape hatch.** OpenFEMA has dozens of datasets beyond the headline five. A generic query tool with the full OData parameter set surfaces the rest without a per-dataset tool explosion. The dataset name is looked up in the OpenFEMA dataset catalog, which supplies its API version (datasets range from v1 to v4, and a wrong version 404s); a name missing from the catalog fails before any data request. The Content-Type check before forwarding the response body stays as a backstop.

**Literal values in Markdown.** Tool formatters escape dynamic strings at rendering boundaries with the framework’s `escapeMarkdownInline`; handler results and enrichment stay raw. Table headers and cells share `markdown-table.ts`, retaining compact JSON for nested values, `null`, `""` for empty strings, and empty cells for missing fields. Markdown punctuation, HTML and entity-like text remain literal after parsing. Controls, line breaks and edge whitespace in any key or nested string select complete compact fenced JSON instead: flattening would lose data, and multiline values cannot occupy headings or table rows. Compact JSON escapes CR/LF, so embedded fence runs cannot close its one-line payload. Enrichment notices render independently through the same fallback rule; no encoded text reaches `structuredContent`. Row budgets charge escaped Markdown or fallback JSON without splitting records; safe rows in a mixed fallback page keep their conservative Markdown charge, and continuation offsets retain every row. A string whose text is `null` still reads like null in an ordinary table; `structuredContent` is exact.

---

## Known Limitations

- **Akamai blocks un-encoded `$` params.** The service layer must percent-encode `$` as `%24` in all query parameters. This is already the standard behavior of `new URLSearchParams()` in Node/Bun.
- **NFIP policy reads can time out** even for a ZIP. Retry or add a more selective filter.
- **`count` is `0` without `$inlinecount=allpages`.** The total is `metadata.count`, which is 0 by default. Always request `$inlinecount=allpages`.
- **HTML 404 on unknown datasets.** The API returns a Drupal HTML error page (not JSON) for unknown dataset names. The service layer detects this via Content-Type and throws a `NotFound` with a clear message.
- **Filter size limits.** Request URLs past about 8,900 characters (`request_too_long`) and filters nested past 100 levels (`filter_too_complex`) are refused upstream; `field in ('a','b')` holds a value list in one level and fewer characters than an `or` chain.
- **Temporal lag.** NFIP and PA data has reporting delays — recent events may have incomplete records for weeks to months after the disaster.

---

## API Reference

**Base URL:** `https://www.fema.gov/api/open/v{N}/{DatasetName}` — `N` is the dataset's version from the `OpenFemaDataSets` catalog (`https://www.fema.gov/api/open/v1/OpenFemaDataSets`)

**OData query parameters** (must be `%24`-encoded in URL):

| Param | Example | Notes |
|:------|:--------|:------|
| `$filter` | `state eq 'TX' and declarationDate ge '2024-01-01T00:00:00.000Z'` | OData 3 filter syntax. String values in single quotes. Supports `eq`, `ne`, `lt`, `le`, `gt`, `ge`, `and`, `or`, `not`, `substringof`. |
| `$select` | `disasterNumber,declarationTitle,state` | Comma-separated field names. Dramatically reduces payload for large result sets. |
| `$top` | `100` | Max records per page. Without it OpenFEMA returns 1,000; it has no 10,000 ceiling (measured 2026-10-16: `DisasterDeclarationsSummaries` with `$select=id` served 10,001, 20,000, and 50,000 rows, `$top=100000` returned all 70,567, and `NfipClaims` answered `$top=10001` and `$top=50000` with HTTP 200). Response time, not a cap, bounds a useful page. |
| `$skip` | `1000` | Offset for pagination. Use `$top + $skip` to page. |
| `$orderby` | `declarationDate desc` | Sort expression. Field + `asc`/`desc`. |
| `$inlinecount` | `allpages` | Only valid value. Returns the total matching count in `metadata.count`. |

**Response envelope:**

Request metadata is nested under `metadata`; the rows sit under a key named for the requested entity (`DataSetFields` for `/v1/DataSetFields`, `OpenFemaDataSetFields` for `/v1/OpenFemaDataSetFields`). `metadata.count` is `0` without `$inlinecount=allpages`; send it on every query to get a real total.

```json
{
  "metadata": {
    "skip": 0,
    "top": 100,
    "filter": "state eq 'TX'",
    "select": null,
    "orderby": "",
    "count": 195,
    "rundate": "2026-06-04T23:17:36.211Z",
    "entityname": "DisasterDeclarationsSummaries",
    "format": "json",
    "metadata": true,
    "version": "v2",
    "url": "..."
  },
  "DisasterDeclarationsSummaries": [ ... ]
}
```

**Error response (400):**

```json
{
  "error": [{
    "name": "OData Query Parser Error",
    "code": "OF_OQP_002",
    "type": "$filter criteria error",
    "message": "Field \"INVALID_FIELD\" not found in the model path ..."
  }]
}
```

**404:** Returns HTML Drupal page. Detect via `Content-Type: text/html`.

**400 (HTML):** The CDN's "Bad Request" page for a request URL past about 8,900 characters — OpenFEMA never sees the request.
