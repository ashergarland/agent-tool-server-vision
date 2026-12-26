# Vision behavior specification

Reviewed against main `b8b2ead46ad3c8a5653bc27e145fac004dca32dd`; the original review used
`833d97c76d92ca833650d826fb1348090df1d5a8`. This page distinguishes
documented policy from implementation observations and unverified cases. Lifecycle describes
intent: `unassigned` means an owner decision establishing the intended status has not been
identified; `proposed` describes an unapproved target. Evidence is independent of lifecycle:
`partial` means the linked evidence covers some, but not all, described cases; `missing` means
the stated case lacks evidence. Implementation and tests alone do not establish supported intent.
Documented policy links identify existing statements, not independent proof of owner approval.
Unresolved discrepancies remain open for the relevant owner. The
[shared standards issue](https://github.com/ashergarland/agent-tool-platform/issues/34)
is a coordination reference, not a dependency on an unpublished contract.

The public, machine-readable definitions are the
[TypeScript schemas and tool definitions](../src/tools/definitions.ts),
[worker schemas](../src/vision_server/schemas.py), [server metadata](../server.json), and
[deployment profiles](../capability-profiles.json). Platform owns generic transport, authorization,
process, and lifecycle contracts; this page describes the Vision boundary rather than duplicating
those contracts. See [configuration](configuration.md), [assets and privacy](assets-and-privacy.md),
[deployment](deployment.md), [providers](providers.md), and [troubleshooting](troubleshooting.md).
At this baseline, [Runtime and Testkit](../package.json) are pinned to `0.5.2`; the deployment
contract reference and reusable workflow revision are `4b1e9353d8c39748cc192d69e4d9c8cc319b0c03`.
These pins have different roles and are not release evidence for Vision.

## Coverage map

| Surface                                | Owner                                               | Controlling specification                                                      | Representative evidence                                                                                                                            | Gap                                                          |
| -------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Four tool schemas, routing, results    | Vision                                              | [definitions](../src/tools/definitions.ts), VISION-001–005                     | [tool tests](../tests/test_tools.py), [analysis tests](../tests/test_analysis.py), [schema tests](../tests/unit/tools.test.ts)                     | Authorization and annotation discrepancy in VISION-001       |
| Inputs, assets, privacy, limits        | Vision; Platform owns scratch workspace             | VISION-001, 006–007; [configuration](configuration.md)                         | [security](../tests/test_security.py), [assets](../tests/test_assets.py), [imaging](../tests/test_imaging.py)                                      | End-to-end denied artifact writes not established            |
| Profiles and providers                 | Vision; operators own provider identity and account | VISION-008; [profiles](../capability-profiles.json), [providers](providers.md) | [profile conformance](../tests/conformance/profile.test.ts), [provider tests](../tests/test_providers.py)                                          | No live provider or inference proof from readiness           |
| Startup, health, cancellation, cleanup | Platform process lifecycle; Vision worker adapter   | VISION-009; [worker client](../src/worker/client.ts)                           | [worker tests](../tests/test_worker.py), [client tests](../tests/unit/worker-client.test.ts), [conformance](../tests/conformance/platform.test.ts) | Active Python cancellation and cleanup not proven end to end |
| Document figure handoff                | Vision and Document Optimizer                       | VISION-010                                                                     | [round trip](../tests/integration/worker-roundtrip.test.ts)                                                                                        | No integrated handoff                                        |

## Rules and acceptance evidence

### VISION-001 — Artifact-producing tools and authorization

**Lifecycle: unassigned; evidence: partial.** Vision owns the tool declarations and domain
behavior; Platform owns the mutation gate. The denial and annotation decisions remain unresolved.

**Documented policy.** The [README](../README.md#profiles) describes setting
`MUTATIONS_ENABLED=true` for both write-classified tools, including comparison without a diff, and
retaining confirmation when appropriate. The policy and its enforcement are under owner review in
[issue #11](https://github.com/ashergarland/agent-tool-server-vision/issues/11) and draft
[PR #12](https://github.com/ashergarland/agent-tool-server-vision/pull/12); the draft reports a
discrepancy and is not merged evidence or an approved policy decision.

**Observed declarations and handler behavior.** Both tools are declared `kind: write`,
`changesState: true`, and `readOnlyHint: false`; both set `destructiveHint: false`. These
declarations and handler observations do not by themselves establish transport-level enforcement
or approval of product intent.
`compare_images` defaults `includeDiff` to false: it compares locally and returns a null
`diffArtifactId`, without creating a diff. With `includeDiff: true`, it stores a diff and returns
its opaque ID when pixels changed, the bounding canvas is within the pixel limit, and storage
succeeds. If no pixels changed, or changed pixels require a bounding canvas over the limit, it
returns a null ID with a warning instead.
`optimize_image_region` stores a crop and returns its ID. Neither operation overwrites its inputs.
See
[definitions and handlers](../src/tools/definitions.ts), [compare](../src/vision_server/tools/compare.py),
[optimize](../src/vision_server/tools/optimize.py), and [assets](assets-and-privacy.md).
Invalid inputs, bounds, storage quota, or other worker failures return errors; correct the input or
configuration and retry only when the error is retryable. Artifacts are subject to TTL and quotas;
use the returned ID as an asset reference within the same principal/application scope.

**Examples and evidence.** The [domain tests](../tests/test_tools.py) check identical images
without a diff, changed images with a retrievable diff, omission at the pixel limit, and crops.
[Asset tests](../tests/test_assets.py) exercise principal isolation at the store layer. The
[package smoke](../scripts/package-smoke.mjs) checks the tool catalogue, analysis evidence,
identical-image comparison, unsafe SVG rejection, missing prerequisites and shutdown; it does not
establish mutation-gate or artifact authorization enforcement. The
[Platform conformance test](../tests/conformance/platform.test.ts) explicitly expects
`destructiveHint matches kind` failures for both tools. This is an unresolved annotation/Platform
expectation mismatch, not evidence of an authorization bypass or a decision to change policy.
The [unit test](../tests/unit/tools.test.ts) asserts the current annotations.

**Proposed acceptance cases; end-to-end evidence missing.** With mutations disabled or required
confirmation denied, each write-classified call (including comparison with and without a diff) is
denied before artifact creation: no ID, output file, or change to either original. With permission,
comparison without a diff returns null and creates no artifact. With `includeDiff: true`, changed
pixels, a within-limit canvas, and successful storage, comparison returns an artifact accessible
to the caller but not another principal. With no changed pixels, or a changed image whose bounding
canvas exceeds the limit, it instead succeeds with a null ID and the respective omission warning.
These successful omissions are not authorization denials or storage failures; a storage failure is
an error, not a successful omission. With permission and successful storage, optimization returns
an artifact scoped to the caller. Originals remain byte-identical in all cases. Add Vision domain
and application-level tests to establish the actual gate, confirmation, storage, and no-output
paths. The current store isolation tests and declared routing do not prove these end-to-end denial
cases; the no-changed-pixels case with `includeDiff: true` lacks a linked domain test. The separate
draft evidence and reported discrepancy remain subject to owner review in
[PR #12](https://github.com/ashergarland/agent-tool-server-vision/pull/12).

### VISION-002 — Analyze an image

**Lifecycle: unassigned; evidence: partial.** Vision owns this rule. The
[README tool description](../README.md#tools) documents the intended surface.

**Observed implementation.** For one valid reference, `analyze_image` returns bounded summary, extracted text,
facts, evidence, confidence, coordinates and provenance. Local SVG uses embedded text; raster
requires OCR. If no supported fact pattern is found, the result records fallback and recommends
native vision for unsupported semantics. It creates no artifact; raster OCR may use a configured
external provider. Invalid images or unavailable OCR fail; correct the reference or prerequisites.
For example, the [SVG round trip](../tests/integration/worker-roundtrip.test.ts) identifies
readiness and port facts from a fixture; [analysis tests](../tests/test_analysis.py) cover bounded
facts and fallback. See [handler](../src/vision_server/tools/analyze.py) and VISION-006/008.

### VISION-003 — Extract text and layout

**Lifecycle: unassigned; evidence: partial.** Vision owns this rule. See the
[README tool description](../README.md#tools) and [provider policy](providers.md).

**Observed implementation.** Given a valid raster and available OCR provider, `extract_text_and_layout` returns
markdown, text, or CSV content, ordered blocks, dimensions, provider provenance, and optional
normalized coordinates. It creates no artifact; managed OCR may transmit image bytes. Invalid
input or provider failure returns an error; retry only retryable failures. For example, requesting
text with coordinates disabled returns blocks without boxes; the
[tool tests](../tests/test_tools.py) exercise formats, coordinates and fallback. See
[handler](../src/vision_server/tools/extract.py) and VISION-008.

### VISION-004 — Compare images

**Lifecycle: unassigned; evidence: partial.** Vision owns this rule. See the
[README tool description](../README.md#tools) and VISION-001 for documented artifact policy.

**Observed implementation.** Two valid rasters are compared locally using the requested threshold and region
limit; results include similarity, dimensions, changed pixels and bounded regions. Optional diff
storage and authorization are governed by VISION-001. Identical images yield zero changed pixels
and no diff by default; different dimensions are reported. Invalid images fail; correct the inputs.
See [handler](../src/vision_server/tools/compare.py) and
[comparison tests](../tests/test_tools.py).

### VISION-005 — Optimize a region

**Lifecycle: unassigned; evidence: partial.** Vision owns this rule. See the
[README tool description](../README.md#tools) and VISION-001 for documented artifact policy.

**Observed implementation.** Given a valid raster and in-bounds positive box, `optimize_image_region` crops,
downscales without upscaling, and encodes PNG, JPEG, or WebP. It returns dimensions, byte counts,
format, normalized box and an artifact ID; VISION-001 governs writes. For example, an out-of-bounds
box is rejected; choose a box inside the image. See [handler](../src/vision_server/tools/optimize.py)
and [crop tests](../tests/test_tools.py).

### VISION-006 — Input and resource boundaries

**Lifecycle: unassigned; evidence: partial.** Vision owns this rule. The
[README input boundary](../README.md#image-input-boundary) and
[configuration](configuration.md) document the policy.

**Observed implementation.** Inputs are strict discriminated `local_path` or `asset` objects, not bare strings,
URLs, or inline data. Local paths must resolve to regular files beneath configured absolute roots;
assets must be accessible to the principal. Raster inputs require PNG, JPEG, or WebP magic and
bounded bytes and pixels; only `analyze_image` accepts bounded local SVG with restricted XML and
rendering evidence. For example, a URL reference is rejected; put a supported image under an
allowed root instead. Limits, including defaults for bytes, pixels, queue, time and output, are in
[configuration](configuration.md); bounded facts, regions and blocks are in
[schemas](../src/tools/definitions.ts). Oversized, unsafe, or invalid inputs fail or produce
explicit truncation/fallback as appropriate; reduce input or inspect metadata. No source image is
modified. See [security tests](../tests/test_security.py), [imaging tests](../tests/test_imaging.py)
and [SVG analysis tests](../tests/test_analysis.py).

### VISION-007 — Data handling

**Lifecycle: unassigned; evidence: partial.** Vision owns this rule; Platform owns scratch
lifecycle. The [assets and privacy policy](assets-and-privacy.md) describes the data boundary.

**Observed implementation.** Local processing keeps image data local; only configured managed raster OCR sends
image bytes to a provider. Output is bounded and normalized, not a raw provider payload. Artifacts
use opaque principal-scoped IDs, quotas and TTL; the default scratch store is removed on shutdown,
while an explicitly configured asset root has a different lifetime. No routine logs should contain
image content, paths, provider endpoints or credentials. On expiry or cross-principal access the
asset is unavailable; recreate it under the correct principal. For example,
[asset tests](../tests/test_assets.py) exercise cross-principal not-found and expiration. See
[privacy](assets-and-privacy.md) and [security guidance](../SECURITY.md).

### VISION-008 — Profiles and OCR providers

**Lifecycle: unassigned; evidence: partial.** Vision owns profile and provider behavior; operators
own provider identity and account policy. See [deployment](deployment.md) and
[provider policy](providers.md).

**Observed declarations and implementation.** `local-package` uses local filesystem/process and no external provider;
`hybrid-azure-package` permits Azure raster OCR with explicitly configured identity. Both are
mutating package profiles; neither declares hosted ingress. Local OCR requires the `ml` extra;
hybrid requires the `azure` extra and valid configuration. Forced local or Azure does not switch;
custom `auto` can fall back locally only for retryable unavailable/timeout errors, not
authentication, quota, validation, or malformed responses. Results identify the actual provider
and fallback. For example, a simulated unavailable provider can fall back, while simulated
authentication failure does not: [tool tests](../tests/test_tools.py),
[provider tests](../tests/test_providers.py). Configuration alone is not proof of provider access:
see [deployment](deployment.md) and [provider readiness](providers.md). Failures require corrected
configuration or credentials; do not retry non-retryable errors blindly.

### VISION-009 — Startup, readiness, cancellation and cleanup

**Lifecycle: unassigned; evidence: partial.** Vision owns its adapter; Platform owns process and
scratch lifecycle. See [configuration](configuration.md) and
[provider readiness](providers.md#local-provider-paddleocr) for documented boundaries.

**Observed implementation.** Application assembly validates configuration and creates the worker
adapter and Platform scratch workspace. A bounded one-shot Python process handles each call; the
health operation checks core imports, roots, storage and required provider status. Local Paddle
readiness checks imports, not model loading or inference. Azure configuration reports degraded
without acquiring a token or verifying quota. Thus a successful local SVG analysis does not prove
raster OCR readiness, and configured Azure is not reported as live-verified. Install the relevant
extras or correct roots/configuration when not ready; see [troubleshooting](troubleshooting.md).

Invocation passes cancellation to Platform's process runner; adapter shutdown drains work and
Platform owns scratch cleanup. Python shuts down its domain runtime after a domain call. Busy,
timeout and cancelled work can fail rather than yield a result; retry only when appropriate.
For example, [client tests](../tests/unit/worker-client.test.ts) cover abort-result mapping and
draining, and [conformance](../tests/conformance/platform.test.ts) exercises scratch lifecycle.
**Evidence gap:** those tests do not establish end-to-end cancellation of active Python work and
child termination/cleanup under all failures. See [worker](../src/vision_server/worker.py) and
[adapter](../src/worker/client.ts).

### VISION-010 — Figure handoff

**Lifecycle: unassigned; evidence: partial.** Vision owns image analysis; Document Optimizer owns
document parsing and figure extraction. Evidence for an integrated handoff is missing.

**Existing boundary, future handoff.** Vision can analyze one already-extracted image reference;
it does not parse or retrieve a surrounding document.
[Document Optimizer](https://github.com/ashergarland/agent-tool-server-document-optimizer/blob/d22e1d25c1e58f97b18685de531a2c91ec14ded0/README.md#vision-and-doc-rag-boundaries)
already owns document parsing and figure extraction/inventory. Its integrated Vision handoff,
owners' version compatibility, failure handling and handoff acceptance tests remain future work.
A local SVG analysis is not proof of such an integration:
[round-trip test](../tests/integration/worker-roundtrip.test.ts).

## Review overlap

[Issue #7](https://github.com/ashergarland/agent-tool-server-vision/issues/7) and
[PR #8](https://github.com/ashergarland/agent-tool-server-vision/pull/8) covered the Platform
migration and packed execution evidence. PR #8 merged at
`b8b2ead46ad3c8a5653bc27e145fac004dca32dd` after the original review; it did not publish Vision.
Its release prerequisite is to confirm Python dependencies for package smoke and repeat release
validation on the final candidate. [PR #12](https://github.com/ashergarland/agent-tool-server-vision/pull/12)
is separate, draft evidence awaiting owner review; this page does not adopt its findings as a
policy decision.
