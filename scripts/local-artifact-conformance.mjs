import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveExecutable } from '@agent-tool-platform/runtime';
import {
  materializeNpmLocalArtifact,
  NpmArtifactMaterializationError,
  verifyNpmLocalArtifact,
} from '@agent-tool-platform/runtime/artifacts';
import { runNpmLocalArtifactConformance } from '@agent-tool-platform/testkit/local-artifact';

const root = fileURLToPath(new URL('../', import.meta.url));
const npmCli = process.env['npm_execpath'];
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const npm = (args) => {
  assert(npmCli, 'Run artifact:conformance through npm');
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  assert(result.status === 0, `npm ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout;
};
const rejects = async (code, operation) => {
  try {
    await operation();
  } catch (error) {
    assert(
      error instanceof NpmArtifactMaterializationError && error.code === code,
      `Expected ${code}, got ${String(error)}`,
    );
    return;
  }
  throw new Error(`Expected ${code}`);
};

const temporary = await realpath(await mkdtemp(join(tmpdir(), 'vision-artifact-')));
try {
  const outside = relative(root, temporary);
  assert(outside.startsWith('..') || isAbsolute(outside), 'Consumer must be outside the checkout');
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const bins = Object.entries(manifest.bin);
  assert(bins.length === 1, 'Expected one executable');
  const [binName, binTarget] = bins[0];
  for (const script of [
    'preinstall',
    'install',
    'postinstall',
    'preprepare',
    'prepare',
    'postprepare',
  ]) {
    assert(manifest.scripts?.[script] === undefined, `Unexpected lifecycle script ${script}`);
  }
  npm(['run', 'build']);
  const packed = JSON.parse(
    npm(['pack', '--ignore-scripts', '--json', '--pack-destination', temporary]),
  );
  assert(packed.length === 1 && packed[0].name === manifest.name, 'Unexpected packed artifact');
  const candidate = packed[0];
  assert(
    candidate.files.some((file) => file.path === binTarget),
    'Packed bin is missing',
  );
  assert(!candidate.files.some((file) => file.path === 'binding.gyp'), 'Unexpected native build');
  const archive = join(temporary, candidate.filename);
  const integrity = `sha512-${createHash('sha512')
    .update(await readFile(archive))
    .digest('base64')}`;
  assert(integrity === candidate.integrity, 'Archive integrity mismatch');
  const spec = {
    packageName: manifest.name,
    version: candidate.version,
    binName,
    integrity,
    lifecycleScripts: 'forbidden',
  };
  const options = async (name) => {
    const consumer = join(temporary, name);
    await mkdir(consumer);
    return { root: consumer, source: { kind: 'archive', path: archive }, npmCliPath: npmCli };
  };
  const layout = await options('layout');
  const prepared = await materializeNpmLocalArtifact(spec, layout);
  assert(prepared.verification.integrity === integrity, 'Prepared integrity changed');
  assert(
    prepared.launch.entrypointPath ===
      join(layout.root, ...prepared.layout.split('/'), 'node_modules', manifest.name, binTarget),
    'Prepared executable differs from package bin',
  );
  await rejects('integrity-mismatch', async () =>
    materializeNpmLocalArtifact(
      { ...spec, integrity: `sha512-${createHash('sha512').update('other').digest('base64')}` },
      await options('bad-integrity'),
    ),
  );
  await rejects('not-materialized', async () =>
    verifyNpmLocalArtifact(spec, await options('empty')),
  );
  await rejects('invalid-input', async () =>
    materializeNpmLocalArtifact(spec, { ...layout, root: 'relative-root' }),
  );
  await rejects('invalid-input', async () =>
    materializeNpmLocalArtifact({ ...spec, lifecycleScripts: 'allowed' }, await options('scripts')),
  );
  const allowed = join(temporary, 'allowed');
  await mkdir(allowed);
  const python = await resolveExecutable('python');
  assert(isAbsolute(python), 'Expected an absolute Python executable');
  const result = await runNpmLocalArtifactConformance({
    launchPaths: { VISION_ALLOWED_ROOTS: allowed, VISION_PYTHON_PATH: python },
    spec,
    materialization: await options('conformance'),
    expectedOutput: '',
  });
  process.stdout.write(`Local artifact conformance passed (${result.checks.length} checks).\n`);
} finally {
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
}
