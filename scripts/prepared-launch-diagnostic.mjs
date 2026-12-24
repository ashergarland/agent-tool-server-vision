import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  buildChildEnvironment,
  materializeNpmLocalArtifact,
  resolveExecutable,
  runBoundedProcess,
  verifyNpmLocalArtifact,
} from '@agent-tool-platform/runtime';

const root = fileURLToPath(new URL('../', import.meta.url));
const npmCli = process.env['npm_execpath'];
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const npm = (args) => {
  assert(npmCli, 'Run the diagnostic through npm');
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  });
  assert(!result.error && result.status === 0, 'npm build or pack failed');
  return result.stdout;
};

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGP8//8/AymAiSTVoxpGNQwpDQBVbQMdPVIhQwAAAABJRU5ErkJggg==',
  'base64',
);

export const runCase = async (launch, consumer, extra, expectedError) => {
  const result = await runBoundedProcess({
    executablePath: launch.executablePath,
    args: [launch.entrypointPath],
    label: 'prepared Vision diagnostic',
    cwd: dirname(launch.entrypointPath),
    env: buildChildEnvironment({
      pathEntries: [dirname(launch.executablePath)],
      tempDir: consumer,
      extra,
    }),
    timeoutMs: 15_000,
    maxOutputBytes: 64 * 1024,
    maxStderrBytes: 8 * 1024,
  });
  assert(
    result.code !== null &&
      result.code !== 0 &&
      !result.timedOut &&
      !result.aborted &&
      !result.outputLimitReached &&
      !result.stoppedEarly &&
      result.stdoutBytes === 0 &&
      result.stderr.includes(expectedError),
    'Missing prerequisite did not fail as expected',
  );
};

export const runConfigured = async (
  launch,
  consumer,
  allowed,
  python,
  inside,
  identical,
  outside,
) => {
  const input = new PassThrough();
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let stage = 0;
  let protocolError = false;
  const send = (id, method, params) =>
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  const image = (path) => ({ kind: 'local_path', path });
  const onMessage = (message) => {
    if (message.id !== stage + 1 || message.error || !message.result) {
      protocolError = true;
      return;
    }
    if (stage === 0) {
      if (!message.result.serverInfo) throw new Error('MCP initialization failed');
      input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      send(2, 'tools/list', {});
    } else if (stage === 1) {
      const tools = message.result.tools?.map((tool) => tool.name);
      if (!Array.isArray(tools) || !tools.includes('compare_images')) {
        throw new Error('MCP catalogue is missing compare_images');
      }
      send(3, 'tools/call', {
        name: 'compare_images',
        arguments: { before: image(inside), after: image(identical) },
      });
    } else if (stage === 2) {
      const result = message.result.structuredContent;
      if (
        message.result.isError === true ||
        result?.similarityScore !== 1 ||
        result.changedPixels !== 0
      ) {
        throw new Error('Identical image comparison failed');
      }
      send(4, 'tools/call', {
        name: 'compare_images',
        arguments: { before: image(inside), after: image(outside) },
      });
    } else if (stage === 3) {
      let payload;
      try {
        payload = JSON.parse(message.result.content?.[0]?.text);
      } catch {
        throw new Error('Outside-root denial was not structured');
      }
      if (message.result.isError !== true || payload.code !== 'forbidden') {
        throw new Error('Outside-root image was not explicitly denied');
      }
      input.end();
    } else {
      throw new Error('Unexpected MCP response');
    }
    stage += 1;
  };
  send(1, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'vision-prepared-diagnostic', version: '1.0.0' },
  });
  const result = await runBoundedProcess({
    executablePath: launch.executablePath,
    args: [launch.entrypointPath],
    label: 'configured prepared Vision diagnostic',
    cwd: dirname(launch.entrypointPath),
    env: buildChildEnvironment({
      pathEntries: [dirname(launch.executablePath)],
      tempDir: consumer,
      extra: { VISION_ALLOWED_ROOTS: allowed, VISION_PYTHON_PATH: python },
    }),
    stdin: input,
    timeoutMs: 60_000,
    maxOutputBytes: 256 * 1024,
    maxStderrBytes: 8 * 1024,
    onStdout(chunk) {
      buffer += decoder.write(chunk);
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          onMessage(JSON.parse(line));
        } catch {
          protocolError = true;
        }
        if (protocolError) return false;
      }
      return true;
    },
  });
  assert(
    stage === 4 &&
      !protocolError &&
      buffer.length === 0 &&
      decoder.end().length === 0 &&
      result.code === 0 &&
      !result.timedOut &&
      !result.aborted &&
      !result.outputLimitReached &&
      !result.stoppedEarly &&
      result.stderr.length === 0,
    'Configured MCP diagnostic did not complete cleanly',
  );
};

const main = async () => {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'vision-prepared-diagnostic-')));
  let step = 'Python prerequisites';
  try {
    const outsideCheckout = relative(root, temporary);
    assert(
      outsideCheckout.startsWith('..') || isAbsolute(outsideCheckout),
      'Consumer is not external',
    );
    const python = await resolveExecutable('python');
    const probe = spawnSync(
      python,
      ['-c', 'import sys, numpy, PIL, pydantic_settings; assert sys.version_info[:2] == (3, 11)'],
      {
        cwd: temporary,
        env: buildChildEnvironment({ pathEntries: [dirname(python)], tempDir: temporary }),
        timeout: 15_000,
        maxBuffer: 8 * 1024,
        windowsHide: true,
      },
    );
    assert(
      isAbsolute(python) && !probe.error && probe.status === 0,
      'Python 3.11 prerequisites missing',
    );
    step = 'archive packing';
    npm(['run', 'build']);
    const packed = JSON.parse(
      npm(['pack', '--ignore-scripts', '--json', '--pack-destination', temporary]),
    );
    assert(packed.length === 1, 'Expected one archive');
    const candidate = packed[0];
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    assert(
      candidate.name === manifest.name &&
        candidate.version === manifest.version &&
        manifest.bin?.['agent-tool-vision'] === 'dist/stdio.js',
      'Unexpected package identity',
    );
    const integrity = `sha512-${createHash('sha512')
      .update(await readFile(join(temporary, candidate.filename)))
      .digest('base64')}`;
    assert(candidate.integrity === integrity, 'Archive integrity mismatch');
    const spec = {
      packageName: candidate.name,
      version: candidate.version,
      binName: 'agent-tool-vision',
      integrity,
      lifecycleScripts: 'forbidden',
    };
    const consumer = join(temporary, 'consumer');
    await mkdir(consumer);
    const options = {
      root: consumer,
      source: { kind: 'archive', path: join(temporary, candidate.filename) },
      npmCliPath: npmCli,
    };
    step = 'Runtime materialization';
    const prepared = await materializeNpmLocalArtifact(spec, options);
    step = 'Runtime verification';
    const verified = await verifyNpmLocalArtifact(spec, options);
    assert(
      prepared.disposition === 'materialized' &&
        verified.disposition === 'already-materialized' &&
        verified.verification.integrity === integrity &&
        verified.verification.installationDigest === prepared.verification.installationDigest &&
        verified.launch.entrypointPath === prepared.launch.entrypointPath &&
        verified.launch.executablePath === prepared.launch.executablePath &&
        !relative(consumer, verified.launch.entrypointPath).startsWith('..') &&
        !isAbsolute(relative(consumer, verified.launch.entrypointPath)),
      'Prepared artifact verification failed',
    );
    process.stdout.write('Prepared archive: integrity and installation verified\n');
    const allowed = join(temporary, 'allowed');
    await mkdir(allowed);
    const inside = join(allowed, 'inside.png');
    const identical = join(allowed, 'identical.png');
    const outside = join(temporary, 'outside.png');
    await writeFile(inside, png);
    await writeFile(identical, png);
    await writeFile(outside, png);
    let failed = false;
    for (const [label, extra, expected] of [
      ['neither', {}, 'VISION_ALLOWED_ROOTS'],
      ['roots only', { VISION_ALLOWED_ROOTS: allowed }, 'Python 3 was not found'],
      ['Python only', { VISION_PYTHON_PATH: python }, 'VISION_ALLOWED_ROOTS'],
    ]) {
      step = label;
      try {
        await runCase(verified.launch, consumer, extra, expected);
        process.stdout.write(`${label}: missing prerequisite rejected\n`);
      } catch {
        failed = true;
        process.stderr.write(`${label}: prerequisite rejection failed; process output withheld\n`);
      }
    }
    step = 'configured MCP';
    try {
      await runConfigured(verified.launch, consumer, allowed, python, inside, identical, outside);
      process.stdout.write(
        'both: MCP, image comparison, outside-root denial, and shutdown passed\n',
      );
    } catch {
      failed = true;
      process.stderr.write('both: configured MCP diagnostic failed; process output withheld\n');
    }
    if (failed) process.exitCode = 1;
  } catch {
    process.stderr.write(
      `Prepared Vision diagnostic failed at ${step}; process output withheld.\n`,
    );
    process.exitCode = 1;
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
