import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentToolApplication } from '@agent-tool-platform/runtime/capability';
import { createSilentLogger } from '@agent-tool-platform/runtime/logging';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { capability } from '../../src/capability.js';

const white = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGP8//8/AymAiSTVoxpGNQwpDQBVbQMdPVIhQwAAAABJRU5ErkJggg==',
  'base64',
);
const black = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAEElEQVR4nGNgGAWjYBTAAAADEAABPywr7AAAAABJRU5ErkJggg==',
  'base64',
);

const snapshot = async (directory: string): Promise<Record<string, string>> => {
  const files: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files[path.slice(directory.length + 1)] = (await readFile(path)).toString('base64');
    }
  }
  return files;
};

describe.each(['http', 'stdio'] as const)('artifact authorization over %s', (transport) => {
  it.each([
    ['mutations disabled', 'false', 'true'],
    ['confirmation required but not supplied', 'true', 'true'],
    ['mutations enabled without confirmation', 'true', 'false'],
  ])(
    'records actual behavior with %s',
    async (_label, enabled, confirmationRequired) => {
      const root = await mkdtemp(join(tmpdir(), 'vision-authorization-'));
      const assets = join(root, 'assets');
      const before = join(root, 'before.png');
      const after = join(root, 'after.png');
      await mkdir(assets);
      await writeFile(before, white);
      await writeFile(after, black);
      const env = {
        NODE_ENV: 'test',
        AUTH_MODE: 'disabled',
        VISION_ALLOWED_ROOTS: root,
        VISION_ASSET_ROOT: assets,
        VISION_PROVIDER_MODE: 'local',
        MUTATIONS_ENABLED: enabled,
        MUTATION_CONFIRMATION_REQUIRED: confirmationRequired,
        ...(process.env.VISION_PYTHON_PATH === undefined
          ? {}
          : { VISION_PYTHON_PATH: process.env.VISION_PYTHON_PATH }),
      };
      const application =
        transport === 'http'
          ? await createAgentToolApplication(capability, { logger: createSilentLogger(), env })
          : undefined;
      const client =
        transport === 'stdio' ? new Client({ name: 'vision-test', version: '1' }) : undefined;
      try {
        if (application) await application.start();
        if (client) {
          await client.connect(
            new StdioClientTransport({
              command: process.execPath,
              args: ['--import', 'tsx', 'src/stdio.ts'],
              cwd: process.cwd(),
              env: {
                ...env,
                PATH: process.env.PATH ?? '',
                ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
                ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
              },
              stderr: 'pipe',
            }),
          );
        }

        const invoke = async (name: string, input: Record<string, unknown>) => {
          if (application) {
            const response = await application.http.inject({
              method: 'POST',
              url: `/tools/${name}`,
              payload: input,
            });
            return {
              error: response.statusCode !== 200,
              status: response.statusCode,
              body: response.json<{
                result?: Record<string, unknown>;
                error?: { code: string; message: string };
              }>(),
            };
          }
          if (!client) throw new Error('Missing stdio client');
          const response = CallToolResultSchema.parse(
            await client.callTool({ name, arguments: input }),
          );
          const errorContent = response.content.find((item) => item.type === 'text');
          return {
            error: response.isError === true,
            status: undefined,
            body: {
              result: response.structuredContent,
              error:
                response.isError === true && errorContent?.type === 'text'
                  ? (JSON.parse(errorContent.text) as { code: string; message: string })
                  : undefined,
            },
          };
        };

        const reference = (path: string) => ({ kind: 'local_path', path });
        const cases = [
          {
            name: 'compare_images',
            input: { before: reference(before), after: reference(after) },
            artifact: 'diffArtifactId',
            writes: false,
          },
          {
            name: 'compare_images',
            input: { before: reference(before), after: reference(after), includeDiff: true },
            artifact: 'diffArtifactId',
            writes: true,
          },
          {
            name: 'optimize_image_region',
            input: {
              image: reference(before),
              box: { x: 0, y: 0, width: 16, height: 16 },
              outputFormat: 'png',
            },
            artifact: 'artifactId',
            writes: true,
          },
        ];

        for (const sample of cases) {
          const prior = await snapshot(assets);
          const refused = await invoke(sample.name, { ...sample.input, confirm: false });
          expect(refused.error).toBe(true);
          if (application) expect(refused.status).toBe(400);
          expect(refused.body.result).toBeUndefined();
          expect(refused.body.error).toMatchObject({
            code: 'bad_request',
            message: `Invalid input for tool ${sample.name}`,
          });
          expect(await snapshot(assets)).toEqual(prior);
          expect(await readFile(before)).toEqual(white);
          expect(await readFile(after)).toEqual(black);

          const actual = await invoke(sample.name, sample.input);
          expect(actual.error).toBe(false);
          const id = actual.body.result?.[sample.artifact];
          const current = await snapshot(assets);
          if (sample.writes) {
            expect(id).toEqual(expect.any(String));
            expect(current).toMatchObject(prior);
            expect(Object.keys(current).filter((path) => !(path in prior))).toHaveLength(2);
            expect(Object.keys(current).some((path) => path.endsWith(`${String(id)}.bin`))).toBe(
              true,
            );
            expect(Object.keys(current).some((path) => path.endsWith(`${String(id)}.json`))).toBe(
              true,
            );
            const artifact = { kind: 'asset', assetId: id };
            const readBack = await invoke('compare_images', { before: artifact, after: artifact });
            expect(readBack.error).toBe(false);
            expect(readBack.body.result).toMatchObject({ changedPixels: 0, diffArtifactId: null });
            expect(await snapshot(assets)).toEqual(current);
          } else {
            expect(id).toBeNull();
            expect(current).toEqual(prior);
          }
          expect(await readFile(before)).toEqual(white);
          expect(await readFile(after)).toEqual(black);
        }
      } finally {
        await client?.close();
        await application?.shutdown();
        await rm(root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
