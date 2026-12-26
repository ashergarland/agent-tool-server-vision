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

## Results and gaps

Pending local execution. Transport tests, worker execution, and actual host confirmation operation
must be reported separately; a local simulated decision is not evidence of a deployed host.
