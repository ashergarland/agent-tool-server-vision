import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runDeploymentContractConformance } from '@agent-tool-platform/testkit/deployment';

const declaration = JSON.parse(
  await readFile(fileURLToPath(new URL('../capability-profiles.json', import.meta.url)), 'utf8'),
);
const result = runDeploymentContractConformance({ declaration });

process.stdout.write(`Deployment contract conformance passed (${result.checks.length} checks).\n`);
