import { spawn } from 'child_process';
import path from 'path';
import type { Task } from './taskQueue.js';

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

    /**
     * Launch worker: npx wdio run <config> --spec <path>
     */
    const cmd = `npx wdio run "${configPath}" --spec "${absoluteSpecPath}"`;
    const child = spawn(cmd, [], {
      stdio: 'inherit',
      shell: true,
      env: workerEnv,
    });

    let timeoutWatcher: NodeJS.Timeout | null = null;
    if (timeoutMs) {
      timeoutWatcher = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`Task timeout after ${timeoutMs / 1000}s`));
      }, timeoutMs);
    }

    child.on('close', (code) => {
      if (timeoutWatcher) clearTimeout(timeoutWatcher);
      // code is null when the worker was killed by a signal: that is a failure
      resolve(code ?? 1);
    });

    child.on('error', (err) => {
      if (timeoutWatcher) clearTimeout(timeoutWatcher);
      reject(err);
    });
  });
}
