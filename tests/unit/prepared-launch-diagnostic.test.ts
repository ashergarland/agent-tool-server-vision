import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type * as Runtime from '@agent-tool-platform/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@agent-tool-platform/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof Runtime>()),
  runBoundedProcess: vi.fn(),
}));

import { runBoundedProcess } from '@agent-tool-platform/runtime';
// @ts-expect-error The executable diagnostic is an untyped JavaScript module.
const diagnostic = (await import('../../scripts/prepared-launch-diagnostic.mjs')) as unknown as {
  runCase: (
    launch: { executablePath: string; entrypointPath: string },
    consumer: string,
    extra: Record<string, string>,
    expected: string,
  ) => Promise<void>;
  runConfigured: (
    launch: { executablePath: string; entrypointPath: string },
    consumer: string,
    allowed: string,
    python: string,
    inside: string,
    identical: string,
    outside: string,
  ) => Promise<void>;
};
const { runCase, runConfigured } = diagnostic;

const launch = {
  executablePath: process.execPath,
  entrypointPath: join(tmpdir(), 'dist', 'stdio.js'),
};
const consumer = join(tmpdir(), 'consumer');
const allowed = join(tmpdir(), 'allowed');
const python = join(tmpdir(), 'python');
const inside = join(allowed, 'inside.png');
const identical = join(allowed, 'identical.png');
const outside = join(tmpdir(), 'outside.png');
const success = {
  code: 0,
  stderr: '',
  stdoutBytes: 0,
  timedOut: false,
  aborted: false,
  outputLimitReached: false,
  stoppedEarly: false,
  terminationSignal: null,
  stdinBytes: 0,
  stdout: '',
  durationMs: 1,
};

afterEach(() => {
  vi.resetAllMocks();
  delete process.env['VISION_TEST_UNRELATED_SECRET'];
});

describe('prepared launch diagnostic', () => {
  it('requires a clean, specific missing-prerequisite failure', async () => {
    vi.mocked(runBoundedProcess).mockResolvedValue({
      ...success,
      code: 1,
      stderr: 'VISION_ALLOWED_ROOTS is required',
    });
    await runCase(launch, consumer, {}, 'VISION_ALLOWED_ROOTS');
    await expect(runCase(launch, consumer, {}, 'Python 3 was not found')).rejects.toThrow();
    vi.mocked(runBoundedProcess).mockResolvedValue({ ...success, code: 0 });
    await expect(runCase(launch, consumer, {}, 'VISION_ALLOWED_ROOTS')).rejects.toThrow();
  });

  it.each([
    ['forbidden', true],
    ['not_found', false],
  ])('requires outside-root forbidden, not %s', async (denialCode, shouldPass) => {
    process.env['VISION_TEST_UNRELATED_SECRET'] = 'must-not-be-forwarded';
    vi.mocked(runBoundedProcess).mockImplementation(async (spec) => {
      const input = spec.stdin;
      const onStdout = spec.onStdout;
      if (!input || !onStdout) throw new Error('Expected interactive process');
      expect(spec.executablePath).toBe(launch.executablePath);
      expect(spec.args).toEqual([launch.entrypointPath]);
      expect(spec.cwd).toBe(dirname(launch.entrypointPath));
      expect(spec.env['VISION_TEST_UNRELATED_SECRET']).toBeUndefined();
      expect(spec.env['VISION_ALLOWED_ROOTS']).toBe(allowed);
      expect(spec.env['VISION_PYTHON_PATH']).toBe(python);
      expect(spec.env['PATH']).toBe(dirname(launch.executablePath));
      const messages = [
        { id: 1, result: { serverInfo: { name: 'vision' } } },
        { id: 2, result: { tools: [{ name: 'compare_images' }] } },
        { id: 3, result: { structuredContent: { similarityScore: 1, changedPixels: 0 } } },
        {
          id: 4,
          result: { isError: true, content: [{ text: JSON.stringify({ code: denialCode }) }] },
        },
      ];
      let index = 0;
      const requests: { params: { arguments: { after: { path: string } } } }[] = [];
      await new Promise<void>((resolve) => {
        input.on('data', (chunk: Buffer) => {
          for (const line of chunk.toString().trim().split('\n')) {
            const request = JSON.parse(line) as {
              id?: number;
              params: { arguments: { after: { path: string } } };
            };
            if (!request.id) continue;
            requests.push(request);
            const response = messages[index++];
            queueMicrotask(() => {
              if (onStdout(Buffer.from(`${JSON.stringify(response)}\n`)) === false) resolve();
            });
          }
        });
        input.on('end', resolve);
      });
      expect(requests[2]?.params.arguments).toEqual({
        before: { kind: 'local_path', path: inside },
        after: { kind: 'local_path', path: identical },
      });
      expect(requests[3]?.params.arguments.after.path).toBe(outside);
      return { ...success, stoppedEarly: !shouldPass };
    });
    if (shouldPass) {
      await expect(
        runConfigured(launch, consumer, allowed, python, inside, identical, outside),
      ).resolves.toBeUndefined();
    } else {
      await expect(
        runConfigured(launch, consumer, allowed, python, inside, identical, outside),
      ).rejects.toThrow();
    }
  });
});
