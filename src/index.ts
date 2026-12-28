import fs from 'fs';
import path from 'path';
import { loadConfig } from './configLoader.js';
import { DeviceManager, type Device } from './deviceManager.js';
import { TaskQueue, type Task } from './taskQueue.js';
import { executeTask } from './testExecutor.js';
import { ResultsManager, type TestResult } from './resultsManager.js';
import { patchConfig } from './configPatcher.js';
import { flattenIsolatedResults } from './outputIsolation.js';
import { assertSafeColumns, assertSafeRerunSpecs } from './inputGuards.js';

// Re-export the resolver for package consumers
export { resolveData, isRunnerActive } from './testDataResolver.js';

/**
 * Orchestrates the entire parallel test execution.
 *
 * @param {string}   configPath - Absolute path to WDIO config.
 * @param {any[]}    testData   - Array of data rows (already sliced/filtered).
 * @param {any}      options    - CLI configuration options.
 * @returns The outcome of every task.
 */
export async function executeRunner(
  configPath: string,
  testData: any[],
  options: any = {},
): Promise<TestResult[]> {
  const strategy: string = options.strategy || 'spec-first';
  const maxRetries: number = parseInt(options.retries) || 0;
  const taskTimeout: number | null = options.taskTimeout
    ? parseInt(options.taskTimeout) * 1000
    : null;
  const outputPath: string | null = options.output || null;
  const specOverride: string | null = options.spec || null;
  const isRerun: boolean = options.isRerun || false;

  console.log('Loading WDIO configuration...');
  const wdioConfig = await loadConfig(configPath);

  // Pool management
  const capabilities = wdioConfig.capabilities || [];
  if (capabilities.length === 0) throw new Error('No capabilities found in WDIO config');

  const globalMax: number = wdioConfig.maxInstances || 1;
  let expandedCapabilities: any[] = [];
  // Interleaved (A, B, A, B, ...) so that short runs and --max-workers still
  // spread tasks over every capability instead of only the first one.
  const slots: number[] = capabilities.map(
    (cap: any) => cap['wdio:maxInstances'] || cap.maxInstances || globalMax,
  );
  for (let i = 0; i < Math.max(...slots); i++) {
    capabilities.forEach((cap: any, idx: number) => {
      if (i < slots[idx]) expandedCapabilities.push(cap);
    });
  }

  // Hard cap on concurrent OS processes, independent of maxInstances math —
  // protects the local machine and the device-grid's concurrency quota from
  // an accidentally huge worker count.
  const maxWorkers: number | null = options.maxWorkers ? parseInt(options.maxWorkers) : null;
  if (maxWorkers && expandedCapabilities.length > maxWorkers) {
    console.log(
      `Capping concurrency at ${maxWorkers} worker(s) (--max-workers), pool was ${expandedCapabilities.length}.`,
    );
    expandedCapabilities = expandedCapabilities.slice(0, maxWorkers);
  } else if (!maxWorkers && expandedCapabilities.length > 20) {
    console.log(
      `⚠️  ${expandedCapabilities.length} concurrent workers requested. If this exceeds your device-grid's concurrency quota, set --max-workers to match it.`,
    );
  }

  let taskList: Task[];
  const configSpecs = resolveConfigSpecs(configPath, wdioConfig);

  if (isRerun) {
    assertSafeRerunSpecs(
      testData.map((record: any) => record.spec),
      specOverride ? [...configSpecs, specOverride] : configSpecs,
      [process.cwd(), getRootDir(configPath, wdioConfig)],
    );
    // Re-run mode: testData is an array of failed TestResult objects
    taskList = testData.map((record: any, idx: number) => ({
      id: `rerun_${idx}`,
      specPath: record.spec,
      data: record.data,
      dataIndex: record.dataIndex ?? idx,
    }));
  } else {
    // Normal mode: Generate task permutations
    const targetSpecs: string[] = specOverride ? [specOverride] : configSpecs;
    if (targetSpecs.length === 0) {
      throw new Error('No spec files provided in config or CLI args.');
    }
    const q = new TaskQueue(targetSpecs, testData, strategy);
    taskList = [];
    while (!q.isEmpty()) {
      const task = q.getNextTask();
      if (task) taskList.push(task);
    }
  }

  assertSafeColumns(taskList.map((task) => task.data));

  // Written last, so that the validation errors above can't leave it behind.
  const configPatch = patchConfig(configPath, wdioConfig);
  const execConfigPath = configPatch?.patchedConfigPath || configPath;
  if (configPatch?.outputDirs.length) {
    console.log(
      `Reporter output dir(s) detected — isolating results per worker under run-<pid>: ${configPatch.outputDirs.join(', ')}`,
    );
  }

  const deviceManager = new DeviceManager(expandedCapabilities);
  const resultsManager = new ResultsManager(outputPath);
  const totalTasks = taskList.length;

  console.log(
    `Device Pool: ${capabilities.length} capability(ies), expanded to ${expandedCapabilities.length} concurrent workers.`,
  );
  if (!isRerun) console.log(`Strategy: ${strategy}`);
  console.log(`Total tasks: ${totalTasks}`);

  return new Promise((resolve) => {
    let activeWorkers = 0;
    let completed = 0;
    let taskIndex = 0;

    /**
     * Recursive task dispatcher that keeps workers balanced.
     */
    const dispatchTasks = (): void => {
      // Termination condition
      if (taskIndex >= taskList.length && activeWorkers === 0) {
        resultsManager.save();
        if (configPatch) {
          configPatch.outputDirs.forEach(flattenIsolatedResults);
          fs.rmSync(configPatch.tempDir, { recursive: true, force: true });
        }
        return resolve(resultsManager.getResults());
      }

      while (taskIndex < taskList.length && deviceManager.hasIdleDevices()) {
        // Concurrency cap
        if (activeWorkers >= expandedCapabilities.length) break;

        const device = deviceManager.getAvailableDevice();
        if (!device) break;

        const task = taskList[taskIndex++];
        deviceManager.markDeviceBusy(device.id);
        activeWorkers++;

        console.log(
          `▶  [${task.id}] → ${task.specPath.split('/').pop()} (data index: ${task.dataIndex})`,
        );

        const capabilityIndex = capabilities.indexOf(device.capability);
        runWithRetry(execConfigPath, task, capabilityIndex, maxRetries, taskTimeout)
          .then(({ code, attempts }) => {
            const status: 'passed' | 'failed' = code === 0 ? 'passed' : 'failed';
            completed++;
            resultsManager.record(task, status, attempts);
            const icon = status === 'passed' ? '✅' : '❌';
            console.log(
              `${icon} [${task.id}] ${status.toUpperCase()} (attempts: ${attempts}) | ${completed}/${totalTasks} done`,
            );
          })
          .catch((err: Error) => {
            completed++;
            resultsManager.record(task, 'failed', maxRetries + 1, err.message);
            console.error(
              `💥 [${task.id}] CRASHED: ${err.message} | ${completed}/${totalTasks} done`,
            );
          })
          .finally(() => {
            deviceManager.markDeviceIdle(device.id);
            activeWorkers--;
            dispatchTasks();
          });
      }
    };

    dispatchTasks();
  });
}

/** The directory WebdriverIO resolves specs from. */
function getRootDir(configPath: string, wdioConfig: any): string {
  return path.resolve(wdioConfig.rootDir ?? path.dirname(configPath));
}

/**
 * Resolves the config's specs the way WebdriverIO does, as paths relative to the current directory
 * so that saved results stay portable between machines.
 */
function resolveConfigSpecs(configPath: string, wdioConfig: any): string[] {
  const rootDir = getRootDir(configPath, wdioConfig);
  // flat(): WebdriverIO also accepts groups of specs as nested arrays
  return (wdioConfig.specs ?? [])
    .flat()
    .map((spec: string) =>
      path.relative(process.cwd(), path.resolve(rootDir, spec)).split(path.sep).join('/'),
    );
}

/**
 * Executes a task with automatic retries on failure.
 */
async function runWithRetry(
  configPath: string,
  task: Task,
  capabilityIndex: number,
  maxRetries: number,
  timeoutMs: number | null,
): Promise<{ code: number; attempts: number }> {
  let attempts = 0;
  let lastCode = -1;

  while (attempts <= maxRetries) {
    attempts++;
    try {
      const code = await executeTask(configPath, task, capabilityIndex, timeoutMs);
      lastCode = code;
      if (code === 0) return { code, attempts };

      if (attempts <= maxRetries) {
        console.warn(
          `⚠️  [${task.id}] failed (exit ${code}), retrying... (${attempts}/${maxRetries})`,
        );
      }
    } catch (err: any) {
      if (attempts <= maxRetries) {
        console.warn(
          `⚠️  [${task.id}] error: ${err.message}, retrying... (${attempts}/${maxRetries})`,
        );
      } else {
        throw err;
      }
    }
  }
  return { code: lastCode, attempts };
}
