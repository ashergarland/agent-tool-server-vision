import { spawn, spawnSync } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { smokePython } from './smoke-python.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const npmCli = process.env['npm_execpath'];

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const comparisonDiagnostic = (response) => {
  const result = response.result;
  let code = 'unavailable';
  let missingDependency = false;
  if (result?.isError === true) {
    try {
      const payload = JSON.parse(result.content?.[0]?.text);
      const knownCodes = [
        'bad_request',
        'forbidden',
        'not_found',
        'limit_exceeded',
        'rate_limited',
        'timeout',
        'upstream_error',
        'internal_error',
      ];
      if (knownCodes.includes(payload.code)) code = payload.code;
      missingDependency = payload.message === 'Python vision dependencies are not installed';
    } catch {
      // Only report known structured fields, never arbitrary worker output.
    }
  }
  return (
    `isError=${result?.isError === true}, code=${code}, missingPythonDependency=${missingDependency}, ` +
    `hasStructuredContent=${result?.structuredContent != null}`
  );
};

const runNode = (args, options = {}) => {
  const result = spawnSync(process.execPath, args, {
    cwd: repositoryRoot,
    env: { ...process.env, npm_config_update_notifier: 'false' },
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${process.execPath} ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout;
};

const runNpm = (args, options = {}) => {
  assert(npmCli, 'package:smoke must be invoked through npm');
  return runNode([npmCli, ...args], options);
};

class McpClient {
  constructor(entrypoint, cwd, processTemp, environment) {
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.nonProtocolOutput = [];
    this.stderr = '';
    this.child = spawn(process.execPath, [entrypoint], {
      cwd,
      env: {
        ...environment,
        USERPROFILE: processTemp,
        TEMP: processTemp,
        TMP: processTemp,
        TMPDIR: processTemp,
        VISION_ALLOWED_ROOTS: cwd,
        VISION_PROVIDER_MODE: 'local',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.consume(chunk));
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });
    this.exit = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => resolve({ code, signal }));
    });
  }

  consume(chunk) {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.dispatch(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  dispatch(line) {
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      this.nonProtocolOutput.push(line);
      return;
    }
    if (typeof response.id !== 'number') return;
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    clearTimeout(pending.timer);
    pending.resolve(response);
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}\n${this.stderr}`));
      }, 30_000);
      timer.unref?.();
      this.pending.set(id, { resolve, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async initialize() {
    const response = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'vision-package-smoke', version: '1.0.0' },
    });
    this.notify('notifications/initialized');
    return response;
  }

  async shutdown() {
    this.child.stdin.end();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Packed stdio entrypoint did not exit')), 15_000);
      timer.unref?.();
    });
    try {
      return await Promise.race([this.exit, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  terminate() {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGKILL');
    }
  }
}

const main = async () => {
  const manifest = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8'));
  const packageName = manifest.name;
  const bins = Object.entries(manifest.bin ?? {});
  assert(typeof packageName === 'string' && packageName.length > 0, 'Package name is missing');
  assert(bins.length === 1, 'Package smoke expects exactly one public executable');
  const [binName, binTarget] = bins[0];

  const temporaryRoot = await mkdtemp(join(tmpdir(), 'vision-package-smoke-'));
  let client;
  try {
    const outside = relative(repositoryRoot, temporaryRoot);
    assert(
      outside.startsWith('..') || isAbsolute(outside),
      'The package consumer must be outside the source checkout',
    );

    runNpm(['run', 'build']);
    const packDirectory = join(temporaryRoot, 'pack');
    await mkdir(packDirectory);
    const packed = JSON.parse(
      runNpm(['pack', '--ignore-scripts', '--json', '--pack-destination', packDirectory]),
    );
    assert(Array.isArray(packed) && packed.length === 1, 'npm pack returned no single candidate');
    const candidate = packed[0];
    assert(candidate.name === packageName, `npm pack selected ${String(candidate.name)}`);

    const packedFiles = candidate.files.map((file) => file.path);
    for (const required of [
      'LICENSE',
      'README.md',
      'dist/public.d.ts',
      'dist/public.js',
      binTarget,
      'package.json',
      'pyproject.toml',
      'src/vision_server/worker.py',
      'src/vision_server/svg_analysis.py',
    ]) {
      assert(packedFiles.includes(required), `Packed package is missing ${required}`);
    }
    for (const forbidden of ['tests/', 'scripts/', '.github/', 'coverage/', 'infra/']) {
      assert(
        !packedFiles.some((path) => path.startsWith(forbidden)),
        `Packed package contains ${forbidden}`,
      );
    }
    assert(
      !packedFiles.some((path) => path.includes('/__pycache__/') || /\.py[co]$/u.test(path)),
      'Packed package contains generated Python bytecode',
    );

    const tarball = join(packDirectory, candidate.filename);
    const consumer = join(temporaryRoot, 'consumer');
    await mkdir(consumer);
    await writeFile(
      join(consumer, 'package.json'),
      `${JSON.stringify(
        { name: 'vision-package-smoke-consumer', private: true, type: 'module' },
        null,
        2,
      )}\n`,
    );
    runNpm(
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball],
      { cwd: consumer },
    );

    const installed = join(consumer, 'node_modules', ...packageName.split('/'));
    const installedManifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
    assert(installedManifest.name === packageName, 'External consumer installed the wrong package');
    assert(
      installedManifest.version === candidate.version,
      'Installed version differs from the packed candidate',
    );
    assert(installedManifest.bin?.[binName] === binTarget, 'Installed bin target changed');

    await writeFile(
      join(consumer, 'consumer.mjs'),
      `import { capability, capabilityManifest } from ${JSON.stringify(packageName)};\n` +
        `if (capability.manifest !== capabilityManifest) throw new Error('exports do not compose');\n` +
        `if (capability.tools.length !== 4) throw new Error('unexpected tool catalogue');\n`,
    );
    runNode(['consumer.mjs'], { cwd: consumer });

    const installedEntry = join(installed, binTarget);
    await access(installedEntry, fsConstants.R_OK);
    const installedBin = join(
      consumer,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? `${binName}.cmd` : binName,
    );
    await access(installedBin, fsConstants.R_OK);
    if (process.platform !== 'win32') {
      assert(((await stat(installedBin)).mode & 0o111) !== 0, 'Installed bin is not executable');
    }

    const python = await smokePython(installed, temporaryRoot);
    const minimalEnvironment = {
      PATH: process.env['PATH'] ?? '',
      ...(process.env['SYSTEMROOT'] ? { SYSTEMROOT: process.env['SYSTEMROOT'] } : {}),
      ...(process.env['WINDIR'] ? { WINDIR: process.env['WINDIR'] } : {}),
      ...(python ? { VISION_PYTHON_PATH: python } : {}),
      TEMP: consumer,
      TMP: consumer,
      TMPDIR: consumer,
    };
    const missingRoots = spawnSync(process.execPath, [installedEntry], {
      cwd: consumer,
      env: minimalEnvironment,
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
    });
    assert(
      missingRoots.status !== 0 && missingRoots.stderr.includes('VISION_ALLOWED_ROOTS'),
      'Packed entrypoint accepted missing allowed roots',
    );
    const missingPython = spawnSync(process.execPath, [installedEntry], {
      cwd: consumer,
      env: {
        ...minimalEnvironment,
        VISION_ALLOWED_ROOTS: consumer,
        VISION_PYTHON_PATH: join(consumer, 'missing-python'),
      },
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
    });
    assert(missingPython.status !== 0 && !missingPython.error, 'Missing Python was not rejected');

    const fixture = join(consumer, 'smoke.svg');
    const raster = join(consumer, 'smoke.png');
    const unsafeSvg = join(consumer, 'unsafe.svg');
    const processTemp = join(consumer, 'process-temp');
    await mkdir(processTemp);
    await writeFile(
      fixture,
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">' +
        '<rect width="400" height="200" fill="#ffffff"/>' +
        '<text x="10" y="30">Revision state</text><text x="10" y="60">Degraded</text>' +
        '<text x="10" y="90">server_started address=127.0.0.1 port=4321</text></svg>',
    );
    await writeFile(
      raster,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGP8//8/AymAiSTVoxpGNQwpDQBVbQMdPVIhQwAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    await writeFile(
      unsafeSvg,
      '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' +
        '<svg xmlns="http://www.w3.org/2000/svg"><text>&xxe;</text></svg>',
    );

    client = new McpClient(installedEntry, consumer, processTemp, minimalEnvironment);
    const initialized = await client.initialize();
    assert(initialized.result?.serverInfo, 'Packed entrypoint returned no MCP server identity');
    assert(
      initialized.result.serverInfo.version === candidate.version,
      `Packed entrypoint reported ${String(
        initialized.result.serverInfo.version,
      )}, expected ${candidate.version}`,
    );
    const liveWorkspaces = (await readdir(processTemp)).filter((name) =>
      name.startsWith('vision-worker-'),
    );
    assert(
      liveWorkspaces.length === 1,
      `Packed entrypoint created ${liveWorkspaces.length} Vision scratch workspaces`,
    );
    assert(
      (await stat(join(processTemp, liveWorkspaces[0]))).isDirectory(),
      'Packed entrypoint scratch workspace is not a directory',
    );

    const listed = await client.request('tools/list');
    const names = (listed.result?.tools ?? []).map((tool) => tool.name);
    assert(
      JSON.stringify(names) ===
        JSON.stringify([
          'analyze_image',
          'extract_text_and_layout',
          'compare_images',
          'optimize_image_region',
        ]),
      `Packed entrypoint exposed unexpected tools: ${names.join(', ')}`,
    );

    const invocation = await client.request('tools/call', {
      name: 'analyze_image',
      arguments: { image: { kind: 'local_path', path: fixture } },
    });
    assert(invocation.result?.isError !== true, 'analyze_image failed from the packed entrypoint');
    const result = invocation.result?.structuredContent;
    assert(
      result?.facts?.some((fact) => fact.kind === 'listener' && fact.value === '4321'),
      'Packed worker did not return listener evidence',
    );
    assert(result?.fallbackUsed === false, 'Packed worker unexpectedly used fallback');
    assert(
      result.facts.every(
        (fact) => fact.evidence && fact.provenance?.source === 'embedded_svg_text',
      ),
      'Packed worker omitted visual evidence or provenance',
    );
    const compared = await client.request('tools/call', {
      name: 'compare_images',
      arguments: {
        before: { kind: 'local_path', path: raster },
        after: { kind: 'local_path', path: raster },
      },
    });
    assert(
      compared.result?.isError !== true &&
        compared.result?.structuredContent?.similarityScore === 1 &&
        compared.result?.structuredContent?.changedPixels === 0,
      `Packed worker failed to compare identical raster images (${comparisonDiagnostic(compared)})`,
    );
    const unsafe = await client.request('tools/call', {
      name: 'analyze_image',
      arguments: { image: { kind: 'local_path', path: unsafeSvg } },
    });
    assert(unsafe.result?.isError === true, 'Packed worker accepted unsafe SVG');

    const exit = await client.shutdown();
    assert(exit.code === 0, `Packed entrypoint exited with code ${String(exit.code)}`);
    assert(client.nonProtocolOutput.length === 0, 'Packed entrypoint wrote non-protocol stdout');
    assert(client.stderr === '', `Packed entrypoint wrote to stderr:\n${client.stderr}`);
    assert(
      !(await readdir(processTemp)).some((name) => name.startsWith('vision-worker-')),
      'Packed entrypoint left its Platform-owned worker workspace behind',
    );

    process.stdout.write(
      `Package smoke passed for ${packageName}@${candidate.version}: ` +
        `${packedFiles.length} files, installed and invoked outside the repository.\n`,
    );
  } finally {
    client?.terminate();
    await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3 });
  }
};

await main();
