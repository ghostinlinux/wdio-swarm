import { spawn } from 'child_process';
import { createRequire } from 'module';
import path from 'path';
import type { Task } from './taskQueue.js';

/**
 * Finds the `wdio` script of the @wdio/cli installed in the user's project.
 * The package doesn't export its bin, so derive it from the main entry.
 */
function resolveWdioBin(): string {
  let entry: string;
  try {
    entry = createRequire(path.join(process.cwd(), 'package.json')).resolve('@wdio/cli');
  } catch (err: any) {
    throw new Error(`Could not find @wdio/cli, run "npm install @wdio/cli" (${err.message})`);
  }
  const packageDir = path.join('@wdio', 'cli');
  return path.join(entry.slice(0, entry.lastIndexOf(packageDir)), packageDir, 'bin', 'wdio.js');
}

/** How long a timed out worker gets to close its session before it is killed. */
const SHUTDOWN_GRACE_MS = 10_000;

/**
 * Spawns a single WebdriverIO worker for the given task.
 *
 * @param {string} configPath - Path to the WDIO config file.
 * @param {Task}   task       - The task containing the spec and data for this worker.
 * @param {number} capabilityIndex - Index into the config's capabilities this worker must run on.
 * @param {number | null} timeoutMs - Max execution time in milliseconds.
 * @returns {Promise<number>} Resolves with the worker's exit code.
 */
export function executeTask(
  configPath: string,
  task: Task,
  capabilityIndex: number,
  timeoutMs: number | null = null,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const absoluteSpecPath = path.resolve(process.cwd(), task.specPath);

    // Prepare worker environment with injected data, safely coercing all to strings
    const stringifiedData: Record<string, string> = {};
    for (const [key, val] of Object.entries(task.data || {})) {
      stringifiedData[key] = String(val);
    }

    const workerEnv: NodeJS.ProcessEnv = {
      ...process.env,
      WDR_ACTIVE: 'true',
      ...stringifiedData,
      // Read by the wrapper config (see configPatcher.ts)
      WDR_CAPABILITY_INDEX: String(capabilityIndex),
    };

    // Launch worker: wdio run <config> --spec <path>
    // Never through a shell: spec paths can come from a results file.
    const child = spawn(
      process.execPath,
      [resolveWdioBin(), 'run', configPath, '--spec', absoluteSpecPath],
      { stdio: 'inherit', env: workerEnv },
    );

    let timedOut = false;
    let timeoutWatcher: NodeJS.Timeout | null = null;
    if (timeoutMs) {
      timeoutWatcher = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        timeoutWatcher = setTimeout(() => child.kill('SIGKILL'), SHUTDOWN_GRACE_MS);
      }, timeoutMs);
    }

    child.on('close', (code) => {
      if (timeoutWatcher) clearTimeout(timeoutWatcher);
      // Only now is the device free for the next task
      if (timedOut) return reject(new Error(`Task timeout after ${timeoutMs! / 1000}s`));
      // code is null when the worker was killed by a signal: that is a failure
      resolve(code ?? 1);
    });

    child.on('error', (err) => {
      if (timeoutWatcher) clearTimeout(timeoutWatcher);
      reject(err);
    });
  });
}
