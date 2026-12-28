---
name: fema-guide
description: Gates, identifier sources, and OData syntax for the fema_* tools over OpenFEMA, FEMA GIS (DRC and NFHL), and the U.S. Census Geocoder. Use when answering a US federal disaster or flood-zone question (declarations, IA deadlines, open recovery centers, Public Assistance or housing aid totals, NFIP claims, mapped NFHL flood zones), naming a storm or county across FEMA datasets, or writing a fema_query_dataset filter for a dataset the other tools don't cover.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.6"
---

## Scope

Keyless federal sources: OpenFEMA (disaster declarations, IA filing deadlines, Public Assistance funded projects, Individuals and Households Program housing aid, NFIP flood-insurance claims, and the rest of the OpenFEMA catalog through `fema_query_dataset`), FEMA GIS ArcGIS services (open Disaster Recovery Centers on `fema_get_disaster`, National Flood Hazard Layer maps on `fema_get_flood_zone`), and the U.S. Census Geocoder for street-address lookup. OpenFEMA records what FEMA declared, obligated, approved, and paid; it does not hold losses outside FEMA programs.

Records for recent disasters are incomplete. In `FemaWebDisasterSummaries`, null PA totals with a null `paLoadDate` mean either PA not yet loaded (the newest declarations) or PA never declared (DR-1689); check `paProgramDeclared` on `DisasterDeclarationsSummaries` before calling it pending. Neither case is $0. Cite the as-of date: `paLoadDate`, `iaLoadDate`, or a row's `lastRefresh`.

## Identifiers

| Identifier | Where it comes from |
|:--|:--|
| Disaster number | `fema_search_disasters`, or a title search (below). The DR/EM/FM label is the declaration type; the number alone is the key every assistance dataset joins on. |
| 5-digit county FIPS | `matched_areas` from `fema_search_disasters` with a county set, or `designated_areas` from `fema_get_disaster`: state code + county code (`48` + `201`). A `Statewide` area carries county code `000`; it is not a county. |
| County name | Stored differently per dataset (table below). |
| Dataset name | `fema_query_dataset` on dataset `DataSets` (fields `name`, `version`, `title`). Names are case-sensitive. |
| Field names and types | Call `fema_query_dataset` with `limit: 1` for exact queryable top-level keys; `DataSetFields` (filtered by `openFemaDataSet` and `datasetVersion`) adds descriptions/types but includes nested subfields OpenFEMA rejects in queries and omits some top-level keys (such as `DataSets.distribution` and `DataSetFields.srid`). |
| NFIP Community ID (CID) | `community_id` from `fema_get_flood_zone`; joins to `NfipCommunityStatusBook.communityIdNumber` in `fema_query_dataset` for participating communities (federal/tribal codes such as `04FED` are absent). |

One storm usually means several declarations: one per state, often an EM before the DR. Call `fema_search_disasters` with `title: "harvey"` for deduplicated declarations: DR-4332 (TX), DR-4345 (LA), and EM-3382 (LA), plus the unrelated FM-2697 HARVEYTOWN FIRE. The title is a case-insensitive substring, not a storm identifier; combine it with state, declaration type, or dates to narrow the match. Incident types don't always match the storm's name: Tropical Storm Allison (DR-1379) is filed as `Coastal Storm`.

| Dataset | County stored as |
|:--|:--|
| Declarations (`designatedArea`), housing | `Harris County`. Historical records can have parenthesized suffixes. |
| PA funded projects | `Harris County`; state-agency applicants as `Statewide` |
| `PublicAssistanceFundedProjectsSummaries` | `Aransas County`, with `state` as the full name (`Texas`) |
| NFIP claims | 5-digit FIPS `countyCode` (`48201`), no name |
| NFIP policies | First five digits of `censusGeoid` where present |

## Gates

- **Check the matched area before totaling.** Declaration, PA and housing searches match substrings, ignoring case, accents, periods, straight/curly apostrophes, dash style or spacing, and word-initial `Saint`/`Sainte` vs `St.`/`Ste.` (`Mayagüez`, `Doña Ana`, `Yukon-Koyukuk`, `St Tammany Parish`, `Saint Johns County`, and `Prince George’s County` all reach the stored OpenFEMA spellings). Bare `Harris` also matches Harrison. Check `matched_areas` or each row's county. County, Parish, Borough, Census Area and Municipio work with or without parentheses. A suffix keeps its type. For DR-4339, `Adjuntas (Municipio)` finds housing records, while PA files projects under bare `Adjuntas`. Unknown names retain exact/case fallbacks.
- **NFIP needs one county code.** Use a whole name within the state; punctuation, dashes, accents, spacing, and leading `Saint`/`Sainte` vs `St`/`Ste` are ignored, and `St. Croix`, `St. John`, and `St. Thomas` match in `VI` with or without `Island`. In Maryland, bare `Baltimore` matches two codes. Use `Baltimore County` for `24005` or `Baltimore city` for `24510`. Check `resolved_county_code` against the geography you intend, especially for historical declarations. To specify a code directly, replace `county` with `county_code`. Neither filter can include claims with a missing code.
- **County PA totals leave out `Statewide` projects.** These projects are filed under state agencies. When you report a county figure, say it excludes them.
- **IA designation, deadlines, and open DRCs.** `ia_declared` combines legacy `iaProgramDeclared` and `ihProgramDeclared` (IHP), including older IA-only declarations; it does not guarantee housing records. `ia_application_deadline` applies only to IA-declared areas (`null` means no published deadline — never say applications are closed; omitted when `ia_declared` is false). Search rollups cover the whole declaration unless `area_totals_unavailable`; detail and resource flags cover fetched rows, so a false flag with partial coverage cannot establish absence. On `fema_get_disaster`, `recovery_centers` lists open Disaster Recovery Centers when `ia_declared` is true (`[]` when none are open; omitted on non-IA declarations or failed DRC lookups); `status` can lag closures or holidays, so confirm via `notes` and `last_report_date` before traveling.
- **Flood zone lookups are NFHL digital coverage, not a parcel survey.** `fema_get_flood_zone` takes either `address` (1–100 chars) or `latitude`+`longitude` (aliases `lat`/`lon`/`lng`), never both. `mapped: false` means no digital NFHL flood zone layer covers the point — never report zero flood risk. Street addresses are interpolated along road segments by the Census Geocoder, and ambiguous addresses fail with up to five candidates instead of guessing; pass exact coordinates when boundary precision matters. `map_revisions` includes active (`Effective`/`Revalidated`) LOMRs only.
- **Use `fema_get_disaster` for headline funding.** Its `funding` block gives IHP approvals, PA obligations, and HMGP obligations. IHP includes housing and other needs. PA can include categories outside A–B and C–G. Cite the relevant load date and retain nulls. For a county or applicant breakdown, aggregate the project or housing table for that filter. Check each table’s staged count and truncation first. If staging is unavailable, follow `next_offset` through the last page.
- **NFIP claims carry no disaster number.** Scope `fema_search_nfip` by state, county name or FIPS, and loss year. For a named event, pass the exact stored spelling in `flood_event`, such as `Hurricane Harvey`. To discover spellings, remove the event filter and inspect the year-range results. On a staged match, `GROUP BY flood_event` shows the names present on that table, including a NULL group for unnamed losses.
- **Size an NFIP query before you aggregate it.** Compare `total_count` with the canvas row cap named in `fema_search_nfip`'s description; Harris County's Harvey claims alone come to about 49,000. When a match runs past the cap, split it by year range, stage each range onto the same canvas, and combine the tables in SQL with `UNION ALL`. Only a call at offset 0 stages.
- **Group flood zones deliberately.** `rated_flood_zone` mixes current codes (`AE`, `VE`, `X`) with legacy ones (`A01`–`A30`, `V`-numbered, `B`, `C`) and nulls. By FEMA's definitions, every A and V code is the Special Flood Hazard Area (the 100-year floodplain), `B` is moderate hazard, and `C` is minimal hazard. `X` alone doesn't tell you whether a zone is moderate or minimal.
- **A null claim amount means unrecorded, not $0.** SUM skips nulls, so use `COUNT(amount_paid_building)` to count the claims behind a building-payment sum, not `COUNT(*)`.
- **Run heavy calls one at a time.** Respect `retryAfter` on HTTP 429. On `retry_deadline_exceeded`, retry shortly or narrow the filter. A timeout leaves the answer unknown.

## OData for `fema_query_dataset`

| Need | Write |
|:--|:--|
| Text | `state eq 'TX'`: single quotes, exact case |
| Number, boolean | `disasterNumber eq 4332`, `ihProgramDeclared eq true`: unquoted |
| Date | `declarationDate ge '2017-01-01'`, or a full `'2017-01-01T00:00:00.000Z'` |
| Value list | `disasterNumber in (4332,1379)`, `openFemaDataSet in ('NfipClaims','NfipPolicies')` |
| Substring | `substringof('Harris', designatedArea)`: needle first, field second |
| NFIP claims by county | `countyCode eq '48201'` with a quoted five-digit FIPS code |
| NFIP policies by county | `startswith(censusGeoid,'37021')` excludes records missing a GEOID |

`eq` and `substringof` are case-sensitive, and OpenFEMA has no function that folds case. A wrong-case value returns zero rows rather than an error: `state eq 'tx'` and `substringof('harris', designatedArea)` both match nothing. Take the spelling from a row you've already read.

Field names differ between datasets: `stateAbbreviation` on PA project details, `propertyState` on `NfipPolicies`, a full state name on `PublicAssistanceFundedProjectsSummaries`. Call `fema_query_dataset` with `limit: 1` for exact top-level keys (use `DataSetFields` for descriptions/types, noting it lists nested subfields OpenFEMA rejects in queries and omits some top-level keys); if `fema_query_dataset` rejects an unknown field name, the error lists top-level keys from a sample row (excluding the rejected name) when the sample succeeds. Scope `NfipClaims` by state plus `countyCode` or `reportedZipCode`, as `fema_search_nfip` does.

## Workflows

**Money, deadlines, and recovery centers for a disaster.** Find the disaster number. Use `fema_get_disaster` for headline figures, `ia_application_deadline`, and open `recovery_centers`. For a county, filter the assistance tools with its recognized name and type (such as `Harris County`). Check the returned county names. Group PA projects by applicant ID and name, or housing assistance by ZIP. Aggregate each table to the intended geography before joining to avoid multiplying amounts across projects or housing records. Report which PA amount you summed; the tool's field descriptions define each one.

**Flood zone for an address or point.** Call `fema_get_flood_zone` with `address` or `latitude`/`longitude`. Check `mapped`, `flood_zone`, `zone_subtype`, `in_sfha`, elevation/depth, `firm_panel`, and active `map_revisions`. Pass `community_id` into `fema_query_dataset` on `NfipCommunityStatusBook` (`communityIdNumber eq '<cid>'`) for community NFIP participation details.

**Flood claims for an area.** Call `fema_search_nfip` with state, county name or FIPS, and year range at offset 0. Add `flood_event` to restrict the same workflow to a named catastrophe. Aggregate the staged table if present, otherwise follow `next_offset` through the last page.

**A dataset the curated tools don't cover.** List candidates from `DataSets` with `substringof` on `name`, read one row (`limit: 1`) for exact top-level keys (plus `DataSetFields` for types/descriptions), then filter.

**Policies in force by flood zone.** For `NfipPolicies`, try `propertyState eq 'NC' and startswith(censusGeoid,'37021') and policyEffectiveDate le '2026-01-01T00:00:00.000Z' and policyTerminationDate gt '2026-01-01T00:00:00.000Z'`. Select `ratedFloodZone,policyCount` and send `stage: true`, `limit: 1` at offset 0. If the county query times out, add `and reportedZipCode eq '28801'` to try a single ZIP. That total covers only the selected ZIP within the county.

Sum `policyCount` by `ratedFloodZone`. Check `canvas_tables` for truncation before using a SQL total. If all rows fit on the page, aggregate them inline. If staging fails, continue at `next_offset`.

With DataCanvas enabled, staging runs only at offset 0. PA and housing stage matches larger than the returned page. NFIP claims stage when the match exceeds the character budget. For `fema_query_dataset`, preview a page first. If rows remain, request `stage: true` or supply a `canvas_id` to stage up to 50,000 rows. Supplying the ID requests staging even with `stage: false`.

Pass the returned `canvas_id` to `fema_dataframe_describe` for table and column names, then to `fema_dataframe_query` with the statement in `sql`. Reuse the ID to keep related tables together. If it expires, repeat the first source call without the ID, using `stage: true` for `fema_query_dataset`. Use the new ID for subsequent calls.
