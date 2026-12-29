import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { resolveExecutable } from '@agent-tool-platform/runtime';

// The shared release job sets up Node only. Prefer the same hosted Python as Vision CI.
async function basePython(cache) {
  if (cache && isAbsolute(cache)) {
    const root = join(cache, 'Python');
    const versions = await readdir(root).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const candidates = versions
      .filter((v) => /^3\.11\.\d+$/u.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((version) => join(root, version, process.arch, 'bin'));
    return resolveExecutable('python3', {
      pathValue: [...candidates, process.env.PATH].join(delimiter),
    });
  }
  return resolveExecutable('python3');
}

export function corePins(dependencies) {
  if (
    !Array.isArray(dependencies) ||
    !dependencies.length ||
    !dependencies.every(
      (pin) => typeof pin === 'string' && /^[a-z\d][a-z\d._-]*==\d+(?:\.\d+)+$/iu.test(pin),
    )
  ) {
    throw new Error('Expected exact core dependency pins in the packed pyproject.toml');
  }
  return dependencies;
}

export async function smokePython(installed, temporaryRoot) {
  if (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true') {
    return process.env.VISION_PYTHON_PATH;
  }

  const base = await basePython(process.env.RUNNER_TOOL_CACHE);
  const run = (python, args, network = {}) =>
    execFileSync(python, ['-I', ...args], {
      cwd: temporaryRoot,
      encoding: 'utf8',
      env: { HOME: temporaryRoot, TMPDIR: temporaryRoot, PATH: '/usr/bin:/bin', ...network },
      timeout: 180_000,
    });

  // Install wheels only. Never install the checkout or let it supply a missing worker module.
  const metadata = run(base, [
    '-c',
    `import json, sys
if not (3, 11) <= sys.version_info[:2] < (3, 14):
    sys.exit("Vision smoke requires Python 3.11-3.13")
import tomllib
with open(sys.argv[1], "rb") as manifest:
    print(json.dumps(tomllib.load(manifest)["project"]["dependencies"]))`,
    join(installed, 'pyproject.toml'),
  ]);
  const pins = corePins(JSON.parse(metadata));
  const environment = join(temporaryRoot, 'python');
  run(base, ['-m', 'venv', environment]);
  const python = join(environment, 'bin', 'python');
  run(
    python,
    [
      '-m',
      'pip',
      '--isolated',
      '--disable-pip-version-check',
      'install',
      '--only-binary=:all:',
      ...pins,
    ],
    {
      HTTPS_PROXY: process.env.HTTPS_PROXY ?? process.env.https_proxy,
      REQUESTS_CA_BUNDLE: process.env.REQUESTS_CA_BUNDLE,
    },
  );
  run(python, ['-c', 'import numpy, PIL, pydantic_settings']);
  process.stdout.write('Isolated Python smoke environment ready from packaged core pins.\n');
  return python;
}
