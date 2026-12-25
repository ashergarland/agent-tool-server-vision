# Agent guidance

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Vision specification](docs/vision-spec.md)
  before changing behavior. Locate the controlling contract, then write the proposed spec delta and
  acceptance examples before implementation; verify the implementation against them.
- Update affected documentation, examples, and operational guidance in the same PR. For cross-repo
  changes identify affected owners and versions; for internal changes explain why behavior is
  unchanged when applicable.
- Keep Vision domain tests here. Do not copy Platform contracts into this repository.
