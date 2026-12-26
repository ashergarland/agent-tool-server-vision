# Contributing

Keep the TypeScript layer thin and Platform-facing. Tool schemas, routing, configuration, readiness,
and worker result translation belong there. Image decoding, OCR, provider normalization, comparison,
optimization, and visual evidence interpretation remain in Python.

Do not add a second MCP/HTTP server, generic process supervisor, agent host, registry, or deployment
framework. Reuse Agent Tool Platform mechanics. Do not expose arbitrary commands or forward the
parent environment to the worker.

For behavior changes, first locate the controlling contract in the
[Vision specification](docs/vision-spec.md), write the proposed spec delta and concrete acceptance
examples, then implement and verify against them. Update affected docs, examples, and operational
guidance in the same PR. Identify affected owners and versions for cross-repository changes;
internal changes may explain why behavior is unchanged. Keep Vision domain tests in this repository.

Before submitting a change, run the smallest affected tests and then the consolidated gates. The
packed checks require the Python worker's core dependencies to be installed first:

```bash
npm ci
npm run format:check
npm run lint
npm run typecheck
npm run test:coverage
npm run build
npm run openapi:emit
npm run metadata:validate
npm run deployment:validate
npm run deployment:conformance
python -m pip install -e '.[dev]'
npm run artifact:conformance
npm run package:smoke

ruff check .
ruff format --check .
mypy
pytest
```

For release validation, confirm the Python prerequisites for package smoke in the release
environment and repeat validation on the final candidate before publishing; see
[migration PR #8](https://github.com/ashergarland/agent-tool-server-vision/pull/8).

Provider tests must use fakes; CI must not need provider credentials, network inference, model
weights, or a live Azure resource. New image formats require explicit magic/structure, byte, and
decoded-work bounds. New interpretation rules must be generic and tested against more than one
value; never encode benchmark fixture answers in production code.
