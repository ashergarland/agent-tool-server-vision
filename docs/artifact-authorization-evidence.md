# Artifact authorization evidence

## Scope and proposed evidence

Vision owns tool behavior; Platform owns the mutation gate. This is an evidence delta, not a
lifecycle or policy decision. The reviewed rules are
[VISION-001, VISION-004 and VISION-005](https://github.com/ashergarland/agent-tool-server-vision/blob/851f0e0d05bebfa5e47edbe84a095a0cf1e1a9ea/docs/vision-spec.md#vision-001--artifact-producing-tools-and-authorization).
Their lifecycle remains unassigned. In particular, whether comparison without a diff should be
write-gated remains an owner decision.

Base: Vision main `b8b2ead46ad3c8a5653bc27e145fac004dca32dd`, including merged migration
[#8](https://github.com/ashergarland/agent-tool-server-vision/pull/8). The reviewed specification
[#10](https://github.com/ashergarland/agent-tool-server-vision/pull/10) remains open and is a
reference only. Platform Runtime and Testkit are pinned to `0.5.2`; Python image dependencies are
specified in `pyproject.toml`. This work does not repeat the migration's packed execution checks.

Acceptance examples to investigate using local fixtures:

- With mutations disabled or confirmation refused, comparison both with and without a requested
  diff and region optimization should be denied, with no artifact ID or new artifact and unchanged
  original input bytes.
- With permission, changed images compared with a requested diff and a valid optimization produce
  accessible artifacts; comparison without a diff produces no artifact. Originals remain unchanged.

## Observed results

[The isolated regression](../tests/integration/artifact-authorization.test.ts) exercises the real
local stdio process and the assembled HTTP application via in-process injection, each with the
real Python worker and a fresh filesystem asset root. On both transports:

| Configuration                                    | Compare without diff  | Compare with diff       | Optimize                |
| ------------------------------------------------ | --------------------- | ----------------------- | ----------------------- |
| Mutations disabled; confirmation required        | Succeeds, no artifact | Succeeds, artifact made | Succeeds, artifact made |
| Mutations enabled; confirmation required, absent | Succeeds, no artifact | Succeeds, artifact made | Succeeds, artifact made |
| Mutations enabled; confirmation not required     | Succeeds, no artifact | Succeeds, artifact made | Succeeds, artifact made |

Each artifact can be used as an input by the same anonymous principal, and each original remains
byte-identical. An explicit `confirm: false` is rejected as `bad_request` / invalid tool input on
all three calls. The store snapshot and originals remain unchanged after that rejection. It is
schema validation, **not** evidence that a confirmation refusal reached an authorization gate.
The protocols expose no confirmation decision in these tool inputs, so a real host refusal cannot
be exercised here.

### Minimal reproducer and disputed policy

With the project's Python dependencies installed, run:

```bash
VISION_PYTHON_PATH=/absolute/path/to/python npx vitest run tests/integration/artifact-authorization.test.ts
```

In the `mutations disabled` scenario, call `compare_images` with two different local PNGs and
`includeDiff: true`, or `optimize_image_region` with an in-bounds box. Both return artifact IDs and
write `.bin` and `.json` files despite `MUTATIONS_ENABLED=false`. The same happens when mutations
are enabled and confirmation is required but absent. This conflicts with the README's
[conservative gate statement](../README.md#profiles) and the denial acceptance examples in
VISION-001. The no-diff result also conflicts with the documented conservative gate, but whether
that call _should_ be gated is explicitly unresolved; this evidence does not settle it.

Platform 0.5.2's assembled invoker invokes the registered tool without consulting its mutation
gate; the Vision tool schemas do not accept a confirmation field. Owner review of the Platform
and Vision boundary is needed. The test characterizes current behavior, not an endorsement of it.

## Checks and gaps

- Targeted test: six scenarios passed with Node 24, Python 3.12, Runtime/Testkit 0.5.2, numpy
  2.3.5, Pillow 13.0.0, and pydantic-settings 2.10.1.
- `npm run format:check`, `lint`, `typecheck`, `test:coverage` (39 tests), `build`,
  `metadata:validate`, `deployment:validate`, `deployment:conformance` (3 checks),
  `openapi:emit`, and `package:smoke` passed locally.
- `ruff check .`, `ruff format --check .`, `mypy`, and `pytest` (145 tests) passed locally.
- Cross-principal store isolation is covered separately by
  [worker store tests](../tests/test_assets.py); these transport tests use anonymous identity and
  do not prove cross-principal transport isolation.
- HTTP injection is not a network deployment; local stdio is not an actual host's confirmation
  workflow. No provider, credential, deployment, publish, or merge was used.
