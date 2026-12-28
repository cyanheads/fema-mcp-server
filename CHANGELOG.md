# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.9.0](changelog/0.9.x/0.9.0.md) — 2026-12-28 · ⚠️ Breaking

Add fema_get_flood_zone for NFHL lookups, surface IA deadlines and open Disaster Recovery Centers on disaster tools, fix unknown-field hints and county punctuation/Saint folding, and adopt mcp-ts-core 0.13.29 (breaking SQL-gate narrowing) and Bun 1.5.0.

## [0.8.1](changelog/0.8.x/0.8.1.md) — 2026-12-26

County filters now fold accents, punctuation, dashes, and Saint/USVI variants with NFIP close-match suggestions; fema_query_dataset lists valid fields on unknown-field errors and four tools accept common input aliases.

## [0.8.0](changelog/0.8.x/0.8.0.md) — 2026-12-26 · ⚠️ Breaking

NFIP claims can be searched by county name. OpenFEMA dataset previews now stage records for SQL only on request.

## [0.7.0](changelog/0.7.x/0.7.0.md) — 2026-12-20 · ⚠️ Breaking

Stage OpenFEMA datasets for SQL from the first page and search disaster declarations with plural incident names.

## [0.6.0](changelog/0.6.x/0.6.0.md) — 2026-11-21 · ⚠️ Breaking

FEMA disaster details now include funding totals, and assistance records can be staged for SQL.

## [0.5.1](changelog/0.5.x/0.5.1.md) — 2026-11-03

Search declarations by title, inspect each area's program flags, resolve county type spellings across datasets, include legacy IA designations, and preserve literal upstream text in rendered results.

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-10-29

DataCanvas is on by default, the fema-guide skill is published as an MCP resource, server instructions say how NFIP claims are scoped, and the framework moves to mcp-ts-core 0.13.18: escaped error text and code-span trailer values in content[], startup errors that name the bad variable.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-10-18

Empty-search recovery and clearer county and declaration coverage.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-10-16 · ⚠️ Breaking

Row-returning tools bound each page at 100,000 characters and name the next page in next_offset; housing assistance gains county, ZIP, and inspection fields, name filters match case-insensitively, and the DataCanvas SQL gate rejects more functions (breaking).

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-10-03

Framework adoption brings clearer errors and telemetry controls, with corrected registry launch commands and portable production dependency installs.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-09-24

fema_search_nfip pages claims by offset within a 100,000-character inline budget and acquires a canvas only to stage an overflowing match; fema_search_disasters returns only complete declarations past its 10,000-row window, with a date_to continuation.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-09-23 · ⚠️ Breaking

Datasets resolve their OpenFEMA API version from the dataset catalog, OpenFEMA 400 errors name the failing clause and field, and paging past the end returns a notice instead of no_results; fema_search_disasters date_from/date_to now accept only YYYY-MM-DD dates.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-09-19 · ⚠️ Breaking · 🛡️ Security

Canvas IDs are validated when supplied, OpenFEMA calls use one bounded exchange budget without exposing request URLs, sessions default to stateless with explicit overrides, and project tooling adopts the current framework conventions.

## [0.1.14](changelog/0.1.x/0.1.14.md) — 2026-08-23

Adopt mcp-ts-core ^0.12.3 with SDK v2 protocol support, strict tool inputs, explicit stateless hosting, and an opt-in fema_dataframe_drop tool

## [0.1.13](changelog/0.1.x/0.1.13.md) — 2026-07-09

fema_search_nfip raises canvas page size to 5000 for large queries; fema_dataframe_query discloses capped SQL results with LIMIT/OFFSET continuation guidance

## [0.1.12](changelog/0.1.x/0.1.12.md) — 2026-07-09

fema_search_disasters reports total_declarations and repoints pagination to declaration-level counts; fema_query_dataset and fema_get_housing_assistance fix field/sparse-record rendering gaps; mcp-ts-core ^0.10.14 adoption with supply-chain hardening

## [0.1.11](changelog/0.1.x/0.1.11.md) — 2026-07-04

fema_dataframe_describe/query throw typed canvas_unavailable instead of InternalError when DataCanvas is disabled; OpenFemaService throw sites now surface declared recovery hints and drop the raw upstream name field

## [0.1.10](changelog/0.1.x/0.1.10.md) — 2026-07-04 · 🛡️ Security

Declaration-type render prefixes (FM/EM/DR), consistent invalid_state validation across all state-scoped tools, fema_search_nfip no_results contract; mcp-ts-core ^0.10.10 clears 7 bun audit advisories

## [0.1.9](changelog/0.1.x/0.1.9.md) — 2026-06-20

Adopt mcp-ts-core ^0.10.9 — Canvas describe() filter-qualification fix, invalid_sql gate classification, two new devcheck guards (dependency specifiers, plugin manifests), @duckdb/node-api + dev-dep refresh

## [0.1.8](changelog/0.1.x/0.1.8.md) — 2026-06-11

Adopt mcp-ts-core ^0.10.6 — server identity name/title pair, totalCount enrichment on the four capped-list tools, post-pack bundle cleaner

## [0.1.7](changelog/0.1.x/0.1.7.md) — 2026-06-10

NFIP canvas now stages the full matching result set; 3-digit county codes normalize to 5-digit FIPS; unknown-dataset errors no longer leak transport detail

## [0.1.6](changelog/0.1.x/0.1.6.md) — 2026-06-08 · 🛡️ Security

ValidationError for domain-validation failures; mcp-ts-core ^0.10.1 (DataCanvas SQL gate hardened, .mcpbignore re-anchored)

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-06-08

Correct ia_declared to use ihProgramDeclared (IHP flag) with OR rollup across area rows; fix limit/offset pagination to operate on deduplicated declarations

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-06-06

Three API error-handling fixes: Int16 range guard for fema_get_disaster, recovery hint in structuredContent for no-results, sanitized filter error messages

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-06-06

Public hosted endpoint at https://fema.caseyjhand.com/mcp

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-06-05

OpenFEMA required usage disclaimer and dataset citation format added to README

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-06-05 · 🛡️ Security

Initial public release — 8 tools, 1 resource over the OpenFEMA API (disaster declarations, public assistance, housing aid, NFIP claims) with DataCanvas SQL and OData injection hardening
