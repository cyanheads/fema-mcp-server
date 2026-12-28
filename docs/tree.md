# fema-mcp-server - Directory Structure

Generated on: 2026-12-28 20:45:38

```text
fema-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   ├── 0.7.x/
│   ├── 0.8.x/
│   ├── 0.9.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build-name-vocabulary.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── fema-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       └── fema-disaster.resource.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── fema-dataframe-describe.tool.ts
│   │       │   ├── fema-dataframe-drop.tool.ts
│   │       │   ├── fema-dataframe-query.tool.ts
│   │       │   ├── fema-get-disaster.tool.ts
│   │       │   ├── fema-get-flood-zone.tool.ts
│   │       │   ├── fema-get-housing-assistance.tool.ts
│   │       │   ├── fema-get-public-assistance.tool.ts
│   │       │   ├── fema-query-dataset.tool.ts
│   │       │   ├── fema-search-disasters.tool.ts
│   │       │   └── fema-search-nfip.tool.ts
│   │       ├── literal-markdown.ts
│   │       ├── markdown-table.ts
│   │       └── response-budget.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   ├── canvas-accessor.ts
│   │   │   ├── canvas-recovery.ts
│   │   │   ├── stage-assistance.ts
│   │   │   └── stage-dataset.ts
│   │   ├── drc/
│   │   │   └── drc-service.ts
│   │   ├── nfhl/
│   │   │   └── nfhl-service.ts
│   │   └── openfema/
│   │       ├── county-resolver.ts
│   │       ├── name-matcher.ts
│   │       ├── name-vocabulary.ts
│   │       ├── openfema-service.ts
│   │       ├── pa-applicant-names.ts
│   │       ├── types.ts
│   │       └── us-states.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   ├── canvas-provider-default.test.ts
│   │   └── server-config.test.ts
│   ├── helpers/
│   │   ├── openfema-fixtures.ts
│   │   └── rendered-markdown.ts
│   ├── prompts/
│   ├── resources/
│   │   └── fema-disaster.resource.test.ts
│   ├── scripts/
│   │   └── bundle-agent-docs.test.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   └── stage-assistance.test.ts
│   │   ├── county-resolver.test.ts
│   │   ├── drc-service.test.ts
│   │   ├── name-matcher.test.ts
│   │   ├── name-vocabulary-build.test.ts
│   │   ├── nfhl-service.test.ts
│   │   └── openfema-service.test.ts
│   └── tools/
│       ├── canvas-engine-contract.test.ts
│       ├── canvas-input-contract.test.ts
│       ├── fema-assistance-paging.upstream.test.ts
│       ├── fema-dataframe-describe.tool.test.ts
│       ├── fema-dataframe-drop.tool.test.ts
│       ├── fema-dataframe-query.tool.test.ts
│       ├── fema-get-disaster.tool.test.ts
│       ├── fema-get-flood-zone.tool.test.ts
│       ├── fema-get-housing-assistance.tool.test.ts
│       ├── fema-get-public-assistance.tool.test.ts
│       ├── fema-query-dataset.tool.test.ts
│       ├── fema-search-disasters.tool.test.ts
│       ├── fema-search-disasters.upstream.test.ts
│       ├── fema-search-nfip.tool.test.ts
│       ├── fema-search-nfip.upstream.test.ts
│       ├── input-aliases.test.ts
│       ├── literal-markdown.test.ts
│       ├── literal-rendering.test.ts
│       ├── markdown-table.test.ts
│       ├── openfema-timeouts.test.ts
│       └── response-budget.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
