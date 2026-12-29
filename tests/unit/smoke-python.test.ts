import { afterEach, describe, expect, it, vi } from 'vitest';

// @ts-expect-error The package smoke helper is an untyped JavaScript module.
const { corePins, smokePython } = (await import('../../scripts/smoke-python.mjs')) as {
  corePins: (pins: unknown) => string[];
  smokePython: (installed: string, temporaryRoot: string) => Promise<string | undefined>;
};

describe('packed Vision Python setup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('accepts exact core pins from the archive', () => {
    const pins = ['example==1.0', 'another-package==2.0.1'];
    expect(corePins(pins)).toEqual(pins);
  });

  it('rejects empty, unpinned, direct URL and pip option inputs before installation', () => {
    for (const pins of [
      undefined,
      [],
      ['example>=1.0'],
      ['example @ https://example.invalid/worker.whl'],
      ['--extra-index-url==1.0'],
      ['example==1.0', '-r requirements.txt'],
    ]) {
      expect(() => corePins(pins)).toThrow('exact core dependency pins');
    }
  });

  it('leaves local interpreter selection and dependency management to the operator', async () => {
    vi.stubEnv('GITHUB_ACTIONS', undefined);
    vi.stubEnv('VISION_PYTHON_PATH', undefined);
    await expect(smokePython('unused', 'unused')).resolves.toBeUndefined();
    vi.stubEnv('VISION_PYTHON_PATH', process.execPath);
    await expect(smokePython('unused', 'unused')).resolves.toBe(process.execPath);
  });
});
