/**
 * configPatcher.ts
 *
 * wdio-swarm spawns many `wdio run` OS processes concurrently, all off the
 * same wdio.conf.js. If that config wires up a file-based reporter (allure,
 * json, junit, ...) with a static `outputDir`, every worker's reporter races
 * on the same directory and corrupts the results.
 *
 * Likewise, if it lists several capabilities, every `wdio run` would launch the
 * spec on all of them instead of on the one device the task was assigned.
 *
 * And when a `wdio run` is stopped (task timeout, Ctrl+C), WebdriverIO leaves the
 * process running the test alive until that test ends by itself.
 *
 * This generates a temporary wrapper config that scopes every reporter's
 * outputDir to a `run-<pid>` subdirectory per worker, keeps only the capability
 * selected by WDR_CAPABILITY_INDEX, ends the test process along with its
 * `wdio run`, and points `wdio run` at the wrapper instead of the user's file.
 * No changes to the user's own wdio.conf.js are required.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ConfigPatch {
  patchedConfigPath: string;
  /** Private directory holding the wrapper; delete it once the swarm finishes. */
  tempDir: string;
  outputDirs: string[];
}

function findReporterOutputDirs(reporters: any[] = []): string[] {
  const dirs = new Set<string>();
  for (const r of reporters) {
    if (Array.isArray(r) && typeof r[1]?.outputDir === 'string') {
      dirs.add(r[1].outputDir);
    }
  }
  return [...dirs];
}

/**
 * @param {string} configPath - The wdio config path as passed to wdio-swarm.
 * @param {any}    wdioConfig - The already-loaded config object (from loadConfig).
 * @returns The wrapper config to run instead and the base output dirs to
 * flatten once the swarm finishes.
 */
export function patchConfig(configPath: string, wdioConfig: any): ConfigPatch {
  const outputDirs = findReporterOutputDirs(wdioConfig.reporters);

  const originalPath = path.resolve(process.cwd(), configPath);
  const originalDir = path.dirname(originalPath);
  const originalUrl = pathToFileURL(originalPath).href;
  const tsConfigPath = path.join(originalDir, 'tsconfig.json');
  const isolationHelperUrl = pathToFileURL(path.join(__dirname, 'outputIsolation.js')).href;

  const wrapperSource = `import { getIsolatedOutputDir } from ${JSON.stringify(isolationHelperUrl)};
// Fires in the process running the test when its \`wdio run\` is gone
process.once('disconnect', () => process.exit(1));
// Dirs that every process computes alike. Any other is already specific to this worker.
const sharedDirs = ${JSON.stringify(outputDirs)};
const mod = await import(${JSON.stringify(originalUrl)});
const userConfig = mod.config || mod.default?.config || mod.default || mod;

const reporters = (userConfig.reporters || []).map((r) =>
  Array.isArray(r) && sharedDirs.includes(r[1]?.outputDir)
    ? [r[0], { ...r[1], outputDir: getIsolatedOutputDir(r[1].outputDir) }]
    : r,
);

export const config = {
  // WebdriverIO derives these from the config file's location, which is now a temp dir
  rootDir: ${JSON.stringify(originalDir)},
  ${fs.existsSync(tsConfigPath) ? `tsConfigPath: ${JSON.stringify(tsConfigPath)},` : ''}
  ...userConfig,
  reporters,
  capabilities: [userConfig.capabilities[Number(process.env.WDR_CAPABILITY_INDEX)]],
};
`;

  // WebdriverIO only enables TypeScript when the config itself has a TypeScript extension
  const extension = /\.[cm]?tsx?$/.test(configPath) ? 'mts' : 'mjs';
  // mkdtemp: a private, unpredictable directory, so no other user can plant or swap the file
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdio-swarm-'));
  const patchedConfigPath = path.join(tempDir, `wdio.conf.${extension}`);
  fs.writeFileSync(patchedConfigPath, wrapperSource, 'utf-8');

  // Configs that isolate workers themselves with `run-${process.pid}` get merged too
  const mergeDirs = outputDirs.map((dir) =>
    path.basename(dir) === `run-${process.pid}` ? path.dirname(dir) : dir,
  );
  return { patchedConfigPath, tempDir, outputDirs: mergeDirs };
}
