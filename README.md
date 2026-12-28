<div align="center">
  <h1>@cyanheads/fema-mcp-server</h1>
  <p><b>Query FEMA disaster declarations, recovery centers, public assistance, housing aid, NFIP claims, and mapped flood zones via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools • 1 Opt-in Tool • 1 Resource • 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.9.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/fema-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/fema-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/fema-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/fema-mcp-server/releases/latest/download/fema-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22fema-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Ffema-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://fema.caseyjhand.com/mcp](https://fema.caseyjhand.com/mcp)

</div>

---

## Overview

Federal disaster recovery and flood-hazard data from FEMA: disaster declarations, Individual Assistance filing deadlines, open Disaster Recovery Centers, public assistance grants, individual housing assistance, NFIP flood insurance claims, and mapped NFHL flood zones. Search declarations by state or incident, check mapped flood zones by address or coordinates, inspect recovery centers and funding behind any disaster, and run SQL over staged PA projects, housing records, and flood claims.

### Tools

| Tool | Description |
|:---|:---|
| `fema_search_disasters` | Search federal disaster declarations by title, state, incident type, declaration type, date range, and county, including IA filing deadlines |
| `fema_get_disaster` | Look up disaster-wide funding, IA filing deadline, open Disaster Recovery Centers, and designated areas with their program flags |
| `fema_get_public_assistance` | Find PA project obligations, applicants, mitigation amounts, and county FIPS by disaster or state |
| `fema_get_housing_assistance` | Individual assistance housing data for a disaster — owner and renter breakdowns and inspection counts by county/ZIP, filterable by county or ZIP |
| `fema_search_nfip` | Filter NFIP flood insurance claims by location, loss year, and named flood event |
| `fema_get_flood_zone` | Look up the mapped FEMA NFHL flood hazard zone, SFHA status, BFE/depth/velocity, FIRM panel, active LOMRs, and NFIP community for a US address or coordinate pair |
| `fema_dataframe_describe` | List columns and row counts for staged OpenFEMA tables |
| `fema_dataframe_query` | Run a SELECT query against staged FEMA records |
| `fema_dataframe_drop` | Remove a staged DataCanvas table or view — opt-in, absent from `tools/list` by default |
| `fema_query_dataset` | Generic OData query against any dataset in the OpenFEMA catalog — escape hatch for datasets the convenience tools don't cover |

`fema_dataframe_drop` is opt-in: it appears in `tools/list` only when `FEMA_ENABLE_CANVAS_DROP=true`. The other nine tools are always listed.

### Resources

| Resource | Description |
|:---|:---|
| `fema://disaster/{disasterNumber}` | Summary for a specific FEMA disaster declaration — title, state, incident type, programs, incident period |

All resource data is also reachable via tools. Use `fema_get_disaster` for designated-area detail (up to 1,000 rows).

### Skills

| Skill | Description |
|:---|:---|
| `fema-guide` | Gates, identifier sources, and OData syntax for the `fema_*` tools: county naming across datasets, IA deadlines and recovery centers, flood-zone lookups, dollar totals, NFIP scoping, and `fema_query_dataset` filters |

Plugin installs pick up the root `skills/` tree; MCP clients that support the Skills extension read it as `skill://fema-guide/SKILL.md`.

## Capability reference

### `fema_search_disasters` <sub>tool</sub>

- Filters: `title`, `state`, `incident_type`, `declaration_type` (`DR`/`EM`/`FM`), inclusive `date_from`/`date_to` (`YYYY-MM-DD`; aliases `declaration_date_from`/`start_date` and `declaration_date_to`/`end_date`), and `county`. `title`, `incident_type`, and `county` are case-insensitive substring matches (`county` also ignores accents, periods, straight/curly apostrophes, dash style or spacing, and word-initial `Saint`/`Sainte` vs `St.`/`Ste.`). A title such as `harvey` also matches unrelated names such as HARVEYTOWN FIRE. Page with `limit` (1–1000, default 50) and `offset`; a page stops at 100,000 characters and `next_offset` says where to resume.
- Incident searches try literal substrings first. When the snapshot has no literal match, recognized plurals such as `floods` and `tornadoes` also search for the singular. If no rows match and the type is unknown, `notice` lists the snapshot's incident types.
- Returns one summary per disaster number with `designated_area_count`, program flags, `ia_application_deadline` (verbatim ISO 8601 when IA is declared with a published filing date, `null` when IA is declared with no published date — does not mean applications are closed — and omitted when `ia_declared` is false), and declaration totals. With `county`, `total_area_rows` and `matched_areas` (FIPS codes and per-area flags) show the matching areas. Errors: `invalid_state`, `invalid_range` (`date_from` after `date_to`), `request_too_long`.
- Searches the most recent 10,000 designated-area rows. When capped, results are marked `truncated`, totals are lower bounds, and `notice` names the next `date_to`.

County filters across declarations, housing, and PA ignore accents, periods, straight or curly apostrophes (`'`/`’`), dash style or spacing (hyphens and en/em dashes, spaced or unspaced), and word-initial `Saint`/`Sainte` vs `St.`/`Ste.`, and recognize terminal County, Parish, Borough, Census Area, and Municipio with or without parentheses. `Mayagüez` matches `Mayaguez`, `Yukon-Koyukuk` matches `Yukon–Koyukuk`, `St Tammany Parish` and `Saint Johns County` match `St. Tammany Parish` and `St. Johns County`, `Prince George’s County` matches `Prince George's County`, and `Adjuntas (Municipio)` matches `Adjuntas Municipio`. Use bare `Adjuntas` for PA records filed without a type. Unknown names retain exact/case fallbacks. Bare `harris` still matches Harrison, while a suffixed name retains its type. IA flags combine legacy IA and IHP declarations and do not guarantee housing records.

---

### `fema_get_disaster` <sub>tool</sub>

- Requires `disaster_number` from `fema_search_disasters`.
- `funding` reports the IA approval count, IHP/HA/ONA approved dollars, PA and HMGP obligations, and IA/PA load dates from `FemaWebDisasterSummaries`. A null field means FEMA has no reported value. An absent summary or failed funding lookup gets a notice.
- When `ia_declared` is true on fetched rows, returns `ia_application_deadline` (verbatim ISO 8601 or `null` when unpublished — does not mean applications are closed) and `recovery_centers` from FEMA's open Disaster Recovery Centers ArcGIS layer (cached for 10 minutes, matching both `primary_disaster` and `secondary_disaster`; `[]` when none are open). When centers are returned, a notice warns that `status` can lag closures or holidays and to confirm via `notes` and `last_report_date` before traveling. Failed DRC lookups degrade to a notice while preserving the declaration and funding. Non-IA and `not_found` declarations omit `ia_application_deadline` and `recovery_centers` and make zero ArcGIS requests.
- Returns up to 1,000 designated-area records with FIPS codes and each area's `ia_declared`, `pa_declared`, and `hm_declared` flags, incident period, and program flags combined across fetched areas; a missing disaster returns `not_found`. When more rows exist, `areas_truncated`, `total_designated_area_count`, and `notice` disclose partial coverage. False flags do not exclude programs in unfetched rows; use `fema_query_dataset` for the full declaration.

---

### `fema_get_public_assistance` <sub>tool</sub>

- Requires `disaster_number` or `state`; optional `county` (case-, accent-, punctuation-, `Saint`/`St.`-, and dash-insensitive substring), `limit` (1–10000, default 100), and `offset`. A page stops at 100,000 characters; `next_offset` says where to resume.
- Returns applicant IDs and available names, project titles, damage categories, obligations, mitigation amounts, county FIPS, process steps, and obligation dates. Errors include `invalid_state`, `missing_filter`, `not_found`, `request_too_long`, and `canvas_not_found`.

---

### `fema_get_housing_assistance` <sub>tool</sub>

- Requires `disaster_number`; optional `state`, `county` (case-, accent-, punctuation-, `Saint`/`St.`-, and dash-insensitive substring), `zip_code` (5 digits; alias `zip`), `type` (`owners`/`renters`/`both`, default `both`), `limit` (1–10000, default 100), and `offset`. A page stops at 100,000 characters; one `next_offset` continues both owners and renters.
- On the first page, both assistance tools stage the match when it exceeds the inline page and DataCanvas is enabled. PA stages one table. Housing stages one table per nonempty selected dataset. Pass an earlier `canvas_id` to keep tables together. Read `canvas_tables` for each dataset’s `table_name`, `staged_count`, and `truncated` flag. Each table holds up to 50,000 records. Check `truncated` before treating a SQL aggregate as the total for the entire match. Inline `next_offset` still works.
- Returns separate `owners` and `renters` arrays with county/ZIP registrations, approved amounts, and inspection counts, plus `owners_count`/`renters_count`. Owners also carry inspected damage in USD; renters carry damage-degree counts only. Errors include `invalid_state`, `not_found`, `request_too_long`, and `canvas_not_found`.

---

### `fema_search_nfip` <sub>tool</sub>

- Requires `state`. Optional filters include `county` or `county_code`, `zip_code` (alias `zip`), `year_from`/`year_to`, and exact-case `flood_event` (such as `Hurricane Harvey`). Results come newest loss first. Page with `limit` (1–10000, default 1000) and `offset`.
- Send a whole county name within the state or a FIPS code (`48201`, or `201` with `TX`). Names ignore case, accents, spacing, periods, apostrophes, dashes, and leading `Saint`/`Sainte` vs `St`/`Ste`. `Harris`, `Harris County`, and `Harris (County)` resolve to `48201` in Texas, and `St. Croix`, `St. John`, and `St. Thomas` match in VI with or without `Island`. A name search returns `resolved_county_code` even on an empty page. Codes come from OpenFEMA declarations and can be historical.
- If a name matches several codes, `ambiguous_county` lists the choices. In Maryland, specify `Baltimore County` or `Baltimore city`. An unrecognized name or type returns `unknown_county`, listing up to five close matches in that state when a deterministic match exists. Supplying both nonblank filters returns `conflicting_county_filters`.
- Inline claims stop at 100,000 characters; `next_offset` and `notice` say how to continue. Errors: `invalid_state`, `invalid_county_code` (anything but 1–5 digits, or a short code for FM, MH, or PW), `invalid_range` (`year_from` after `year_to`).
- County searches check for claims without a county code across the same state, loss-year range, and optional flood event, using one count-only exchange with no retries and a two-second deadline. The response uses the count only if ready with the primary page. Otherwise it says coverage was not checked. These claims cannot be allocated to the selected county or ZIP. Removing the county filter and optionally searching known ZIPs may help. ZIP results might be incomplete or cross county lines.
- With DataCanvas on (the default), a first-page match over the character budget stages up to 50,000 rows. `canvas_id`, `canvas_table`, and `staged_count` identify the stage, `truncated: true` marks its cap, and `total_count` is the full match. Inspect it with `fema_dataframe_describe`, then query it with `fema_dataframe_query`.

---

### `fema_get_flood_zone` <sub>tool</sub>

- Provide either `address` (1–100 characters, geocoded via the U.S. Census Geocoder `Public_AR_Current` benchmark) or both `latitude` (`-90..90`) and `longitude` (`-180..180`; aliases `lat`, `lon`, `lng`), never both. Issues 1 NFHL `identify` call (`layers=all:1,3,22,28`) for coordinates or 2 calls (Census Geocoder + NFHL) for an address within one shared `FEMA_REQUEST_TIMEOUT_MS` budget.
- Returns `mapped` (keyed strictly on NFHL Layer 28 flood-zone coverage), `coordinates`, `matched_address` (address calls only), `flood_zone`, `zone_subtype`, `in_sfha`, `static_bfe` (preserving negative below-sea-level elevations and dropping `-9999` sentinels), `vertical_datum`, `depth`, `length_unit`, `velocity`, `velocity_unit`, `firm_panel`, `panel_effective_date`, active (`Effective`/`Revalidated`) `map_revisions` (LOMRs), and `community_id` / `community_name` (`community_id` joins `NfipCommunityStatusBook.communityIdNumber` in `fema_query_dataset`).
- When `mapped: false`, zone/panel/community fields are omitted and `notice` discloses that the location is not digitally mapped in NFHL (never "no flood risk"). Address calls append a street-range interpolation caveat in `notice`.
- Errors: `missing_location`, `conflicting_location`, `address_not_found`, `ambiguous_address` (lists up to 5 distinct Census candidates rather than picking index 0), `retry_deadline_exceeded`.

---

### `fema_dataframe_describe` <sub>tool</sub>

- Use the `canvas_id` returned by `fema_query_dataset`, an assistance tool, or `fema_search_nfip`.
- Lists table/view names, column types, nullability, and staged row counts. Typed errors: `canvas_not_found`, `canvas_unavailable`.

---

### `fema_dataframe_query` <sub>tool</sub>

- Pass `canvas_id` and one read-only statement in `sql`. The exact legacy key `query` still works. Send only one key. Migrate spellings such as `Query` and `q-uery` to `sql`.
- Use `SELECT` to query staged data or `SHOW <table>` to inspect its schema. Constant `range()` and `generate_series()` can supply a series for gap-filling.
- DuckDB 2 raises `sql_execution_error` for integer division or remainder by zero. Use `TRY(a // b)` or `TRY(a % b)` for a `NULL` result.
- Rows are capped at the canvas row limit and 100,000 characters; `truncated`/`shown` and OFFSET guidance appear when the result is cut. Errors: `canvas_unavailable`, `canvas_not_found`, `missing_table`, `invalid_sql`, `non_select_statement`, `multi_statement`, `denied_function`, `plan_operator_not_allowed`, `sql_read_only`, `sql_execution_error` (use `TRY_CAST` or filter incompatible values).

---

### `fema_dataframe_drop` <sub>tool</sub>

- Requires `canvas_id` and the exact `table_name` from `fema_dataframe_describe`.
- Removes one staged table or view; `dropped: false` means the name did not exist. Errors: `canvas_not_found`, `canvas_unavailable`.
- Opt-in through `FEMA_ENABLE_CANVAS_DROP=true`.

---

### `fema_query_dataset` <sub>tool</sub>

- Pass the case-sensitive OpenFEMA `dataset` name. Optional inputs are OData `filter`, `select`, `orderby`, `limit` (1–10000, default 100; alias `top`), `offset`, `stage`, and `canvas_id`. Call with `limit: 1` for exact top-level field names and row shape; `DataSetFields` (filtered by `openFemaDataSet` and `datasetVersion`) adds descriptions and types, though it lists some nested subfields OpenFEMA rejects in queries and omits some top-level keys. A page stops at 100,000 characters. Resume at `next_offset` even if staging fails.
- Returns records and `total_count`. Errors: `canvas_not_found` (expired or missing canvas during staging), `unknown_dataset`, `dataset_not_served`, `catalog_unavailable` (retryable), `invalid_filter`, `invalid_select`, `invalid_orderby` (unknown-field errors list sorted top-level keys from a 1-row sample in the message and `data.availableFields`, excluding the rejected name and adding a `limit: 1` shape-inspection hint when a sampled key itself is rejected), `invalid_odata_syntax`, `request_too_long` (URL past about 8,900 characters), `filter_too_complex` (nested more than 100 levels).
- Previews return just the inline page and its metadata. For SQL, pass `stage: true` or an existing `canvas_id`. The ID requests a new table on that canvas even with `stage: false`. With DataCanvas enabled, staging applies to a nonempty page at offset 0 that leaves more rows. Each table holds up to 50,000 matching records. Check `canvas_tables` for `dataset`, `table_name`, `staged_count`, and `truncated` before aggregating. If the server cannot stage the match safely, it explains why in `notice` and keeps the inline page.
- For a list of values, use `field in ('a','b')` instead of chained `or` comparisons (about 90 allowed).
- For `NfipPolicies`, use `propertyState` and `reportedZipCode`. Filter by five-digit county FIPS with `startswith(censusGeoid,'37021')`. Records missing a GEOID cannot match. Narrow large queries by date or ZIP. The `countyCode` field belongs to `NfipClaims`.

---

### `fema://disaster/{disasterNumber}` <sub>resource</sub>

- Requires `disasterNumber` as a string of digits.
- Returns title, state, incident type, declaration type/date, incident period, `programs_declared`, and fetched `designated_area_count` (up to 500). When more rows exist, the summary includes `areas_truncated`, `total_designated_area_count`, and `notice`: programs describe only fetched rows, and an empty list does not establish absence. Use `fema_query_dataset` for full rows. `not_found` points to `fema_search_disasters`.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

OpenFEMA-specific:

- Case-insensitive county and incident type filters, using bundled declaration names plus exact PA county spellings. Refresh with `bun run vocabulary:build`: sequential full exports read declarations in ID order and nonnull PA counties without a sort, with bounded transient retries. Each export must match its reported count; a failed or incomplete refresh leaves the snapshot unchanged.
- `DisasterDeclarationsSummaries` rows collapse to one summary per declaration, with `designated_area_count`
- `fema_search_nfip` requires `state`, which prevents unbounded 2.7M-row fetches
- Aggregate staged assistance, claims, and generic dataset records in DuckDB through DataCanvas
- No API keys required — OpenFEMA is a free, public API

Agent-friendly output:

- Disaster number is the join key across tools, so calls chain without re-searching
- Empty searches return empty arrays, zero totals, and a `notice` with guidance for supplied filters on both response surfaces; assistance calls can check declared programs with `fema_get_disaster`. Paging past a nonzero total has separate offset guidance.
- An OpenFEMA data read that exhausts its retry deadline returns `retry_deadline_exceeded` with the dataset and a recovery hint. Retry shortly or narrow the request. A timeout leaves the match count unknown.
- Typed errors on every tool (`invalid_state`, `invalid_county_code`, `invalid_range`, `not_found`, `missing_filter`, `missing_location`, `conflicting_location`, `address_not_found`, `ambiguous_address`, `unknown_dataset`, `dataset_not_served`, `invalid_filter`, `invalid_select`, `invalid_orderby`, `invalid_odata_syntax`, `request_too_long`, `filter_too_complex`, `canvas_unavailable`), each with a recovery hint
- `designated_area_count` on search results shows whether `fema_get_disaster` is worth a follow-up

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http fema-mcp-server https://fema.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add fema-mcp-server -- npx -y @cyanheads/fema-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "fema-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/fema-mcp-server"]
    }
  }
}
```

No API key is required — OpenFEMA is a free, public API. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

All configuration is validated at startup via Zod schemas in `src/config/server-config.ts`. Key environment variables:

| Variable | Description | Default |
|:---------|:------------|:--------|
| `FEMA_BASE_URL` | OpenFEMA API root. | `https://www.fema.gov/api/open` |
| `FEMA_REQUEST_TIMEOUT_MS` | Total time budget in milliseconds for one upstream request, including retries. | `30000` |
| `CANVAS_PROVIDER_TYPE` | Set `duckdb` for SQL over staged OpenFEMA records or `none` for inline paging. The Claude Desktop bundle uses `none`. | `duckdb` |
| `FEMA_ENABLE_CANVAS_DROP` | Enable the `fema_dataframe_drop` tool. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_SESSION_MODE` | Session mode: `auto`, `stateful`, or `stateless`. | `stateless` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log failed-call arguments and results, redacted by key name. Secrets in free-form values are retained. | `false` |
| `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` | Byte cap per logged payload. | `16384` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP base URL for traces and metrics. | — |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Traces endpoint, used as-is. | — |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | Metrics endpoint, used as-is. | — |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Log export endpoint; logs export only when this is set. | — |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<server-package-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/fema-mcp-server.git
  cd fema-mcp-server && bun install
  cp .env.example .env   # no required variables
  ```

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/fema-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/fema-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/fema-mcp-server:latest"]`. To build locally, `docker build -t fema-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools/resources and inits services. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) — one file per tool. |
| `src/mcp-server/resources` | Resource definitions (`*.resource.ts`). |
| `src/services/openfema` | OpenFEMA REST API client, plus the case-insensitive name matcher and its bundled name vocabulary. |
| `src/services/drc` | FEMA Disaster Recovery Centers ArcGIS Layer 0 client with 10-minute `BoundedCache` snapshot and overflow fallback. |
| `src/services/nfhl` | FEMA National Flood Hazard Layer (NFHL) ArcGIS `identify` and U.S. Census Geocoder client. |
| `src/services/canvas` | DataCanvas integration for assistance, claims, and generic dataset queries. |
| `skills/` | Published agent skill (`fema-guide`), served over MCP via `createApp({ skills })`. |
| `tests/` | Unit and integration tests mirroring `src/`. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools and resources in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## Data sources

Data is provided by keyless U.S. federal public APIs:

- **[OpenFEMA API](https://www.fema.gov/about/openfema/api)** — disaster declarations, IA filing deadlines, Public Assistance, Housing Assistance, NFIP claims, and the OpenFEMA catalog (subject to [OpenFEMA Terms and Conditions](https://www.fema.gov/about/openfema/terms-conditions)).
- **FEMA GIS ArcGIS MapServers** — [Open Disaster Recovery Centers](https://gis.fema.gov/arcgis/rest/services/FEMA/DRC/MapServer/0) and the [National Flood Hazard Layer (NFHL)](https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer).
- **[U.S. Census Bureau Geocoder](https://geocoding.geo.census.gov/geocoder/)** — street-address geocoding (`Public_AR_Current`) for `fema_get_flood_zone`.

> This product uses FEMA's OpenFEMA API and public GIS services, but is not endorsed by FEMA. The Federal Government or FEMA cannot vouch for the data or analyses derived from these data after the data have been retrieved from the Agency's website(s).

When citing OpenFEMA datasets in research or publications, use the format FEMA specifies:

```
Federal Emergency Management Agency (FEMA), OpenFEMA Dataset: <name>. Retrieved from <URL> on <date>.
```

## License

Apache-2.0 — see [LICENSE](./LICENSE) for details.
