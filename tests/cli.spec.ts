import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

// Runs the built CLI (npm test builds it first) in a throwaway project where
// `wdio` is a stub: it logs what it was asked to run, then exits as the row says.
const CLI = path.resolve('dist/bin/runner.js');
const STUB = `#!/usr/bin/env node
const fs = require('fs');
const { pathToFileURL } = require('url');
const [, configPath, , spec] = process.argv.slice(2);
import(pathToFileURL(fs.realpathSync(configPath)).href).then(({ config }) => {
  const browsers = config.capabilities.map((c) => c.browserName);
  for (const [, { outputDir }] of config.reporters ?? []) {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(outputDir + '/' + process.pid + '-result.json', '{}');
  }
  fs.appendFileSync('calls.log', JSON.stringify({ spec, browsers }) + '\\n');
  if (process.env.Mode === 'killed') process.kill(process.pid, 'SIGKILL');
  if (process.env.Mode === 'hang') hang();
  else process.exit(process.env.Mode === 'fail' ? 1 : 0);
});
// Like WebdriverIO: the test runs in a forked worker, and the launcher takes a
// moment to close the session on SIGTERM, then exits without stopping the worker.
function hang() {
  setTimeout(() => {}, 20000);
  if (process.send) return;
  const worker = require('child_process').fork(__filename, process.argv.slice(2), { stdio: 'ignore' });
  fs.appendFileSync('hang.log', 'start ' + worker.pid + '\\n');
  process.on('SIGTERM', () => setTimeout(() => {
    fs.appendFileSync('hang.log', 'end ' + worker.pid + '\\n');
    process.exit(1);
  }, 500));
}
`;

let dir: string;

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content, { mode: 0o755 });
};

function swarm(...args: string[]) {
  return swarmWithEnv({}, ...args);
}

function swarmWithEnv(extraEnv: Record<string, string>, ...args: string[]) {
  fs.rmSync(path.join(dir, 'calls.log'), { force: true });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('WDR_')),
  );
  const run = spawnSync(process.execPath, [CLI, '-c', 'config/wdio.conf.js', ...args], {
    cwd: dir,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
  });
  const log = path.join(dir, 'calls.log');
  const calls = fs.existsSync(log)
    ? fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
  return { code: run.status, output: run.stdout + run.stderr, calls };
}

describe('CLI', { timeout: 30000 }, () => {
  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wdio-swarm-test-')));
    write('package.json', '{"name":"proj","type":"module"}');
    write('node_modules/@wdio/cli/package.json', '{"name":"@wdio/cli","main":"build/index.js"}');
    write('node_modules/@wdio/cli/build/index.js', '');
    write('node_modules/@wdio/cli/bin/wdio.js', STUB);
    write('test/a.js', '');
    const config = (browsers: string[]) =>
      `export const config = { specs: ['../test/a.js'], maxInstances: 2, capabilities: ${JSON.stringify(browsers.map((browserName) => ({ browserName })))} };`;
    write('config/wdio.conf.js', config(['chrome']));
    write('config/multi.conf.js', config(['chrome', 'firefox']));
    write('config/typed.conf.ts', `const n: number = 1;\n${config(['chrome'])}`);
    write('pass.json', '[{"Mode":"pass"},{"Mode":"pass"}]');
    write('fail.json', '[{"Mode":"pass"},{"Mode":"fail"}]');
    write('killed.json', '[{"Mode":"killed"}]');
    write('hang.json', '[{"Mode":"hang"}]');
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('exits 0 when every task passes', () => {
    expect(swarm('-d', 'pass.json').code).toBe(0);
  });

  it('exits 1 when a task fails, and again when its re-run fails', () => {
    expect(swarm('-d', 'fail.json', '--output', 'results.json').code).toBe(1);
    const rerun = swarm('--rerun-failed', 'results.json');
    expect(rerun.code).toBe(1);
    expect(rerun.calls).toHaveLength(1);
  });

  it('exits 1 when a worker is killed by a signal', () => {
    expect(swarm('-d', 'killed.json').code).toBe(1);
  });

  it('exits 1 when a task times out', () => {
    expect(swarm('-d', 'hang.json', '--task-timeout', '2').code).toBe(1);
  });

  it('frees the device of a timed out task before reusing it, and leaves no worker behind', async () => {
    fs.rmSync(path.join(dir, 'hang.log'), { force: true });
    swarm('-d', 'hang.json', '--task-timeout', '2', '--retries', '1');
    const events = fs.readFileSync(path.join(dir, 'hang.log'), 'utf8').trim().split('\n');
    const [first, , second] = events.map((event) => event.split(' ')[1]);
    expect(events).toEqual([`start ${first}`, `end ${first}`, `start ${second}`, `end ${second}`]);
    for (const pid of [first, second]) {
      await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow('ESRCH'), 3000);
    }
  });

  it('exits 1 when the --rerun-failed file is missing or corrupt', () => {
    write('corrupt.json', '{oops');
    expect(swarm('--rerun-failed', 'missing.json').code).toBe(1);
    expect(swarm('--rerun-failed', 'corrupt.json').code).toBe(1);
  });

  it('never lets a spec path from a results file reach a shell', () => {
    const spec = 'a.js$(touch pwned)`touch pwned`";touch pwned;"';
    write(spec, '');
    write('evil.json', JSON.stringify([{ status: 'failed', spec, dataIndex: 0, data: {} }]));
    const { calls } = swarm('--rerun-failed', 'evil.json');
    expect(calls[0].spec).toBe(path.join(dir, spec));
    expect(fs.existsSync(path.join(dir, 'pwned'))).toBe(false);
  });

  it('refuses results files that inject environment variables or outside specs', () => {
    const outside = path.join(dir, '..', `${path.basename(dir)}-outside.js`);
    fs.writeFileSync(outside, '');
    const records = [
      { status: 'failed', spec: 'test/a.js', data: { NODE_OPTIONS: '--import=./evil.mjs' } },
      { status: 'failed', spec: outside, data: {} },
    ];
    for (const record of records) {
      write('evil.json', JSON.stringify([record]));
      const { code, calls } = swarm('--rerun-failed', 'evil.json');
      expect(code).toBe(1);
      expect(calls).toHaveLength(0);
    }
    fs.rmSync(outside);
  });

  it('reads Excel and CSV files', () => {
    const { utils, writeFile } = createRequire(import.meta.url)('xlsx');
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.json_to_sheet([{ Mode: 'pass' }, { Mode: 'fail' }]));
    writeFile(book, path.join(dir, 'data.xlsx'));
    write('data.csv', 'Mode,Note\npass,"a, b"\n\nfail,c\n');
    for (const file of ['data.xlsx', 'data.csv']) {
      const { code, calls } = swarm('-d', file, '--filter', 'Mode=fail');
      expect(code).toBe(1);
      expect(calls).toHaveLength(1);
    }
  });

  it('loads all of --env-file instead of .env, and the environment wins', () => {
    write('plain.json', '[{"Username":"a"}]');
    write('.env', 'WDR_DATA=missing.json');
    write('.env.staging', 'WDR_DATA=plain.json\nMode=fail');
    for (const args of [['--env-file', '.env.staging'], ['--env-file=.env.staging']]) {
      const { code, calls } = swarm(...args);
      expect(calls).toHaveLength(1);
      expect(code).toBe(1); // Mode=fail reached the worker
    }
    expect(swarmWithEnv({ Mode: 'pass' }, '--env-file', '.env.staging').code).toBe(0);
    fs.rmSync(path.join(dir, '.env'));
  });

  it('fails when --env-file does not exist', () => {
    const { code, output, calls } = swarm('-d', 'pass.json', '--env-file', '.env.nope');
    expect(code).not.toBe(0);
    expect(output).toContain('.env.nope');
    expect(calls).toHaveLength(0);
  });

  it('merges reporter output, also when the config isolates workers itself', () => {
    const dirs = ["'./out/allure'", '`./out/allure/run-${process.pid}`'];
    for (const outputDir of dirs) {
      write(
        'config/allure.conf.js',
        `export const config = { specs: ['../test/a.js'], maxInstances: 2, capabilities: [{}], reporters: [['allure', { outputDir: ${outputDir} }]] };`,
      );
      swarm('-c', 'config/allure.conf.js', '-d', 'pass.json');
      const files = fs.readdirSync(path.join(dir, 'out/allure'));
      expect(files.filter((f) => f.endsWith('-result.json'))).toHaveLength(2);
      expect(files).toHaveLength(2);
      fs.rmSync(path.join(dir, 'out'), { recursive: true });
    }
  });

  it('sizes the pool from wdio:maxInstances', () => {
    write(
      'config/max.conf.js',
      "export const config = { specs: ['../test/a.js'], maxInstances: 9, capabilities: [{ 'wdio:maxInstances': 3 }] };",
    );
    const { output } = swarm('-c', 'config/max.conf.js', '-d', 'pass.json');
    expect(output).toContain('expanded to 3 concurrent workers');
  });

  it("resolves specs from the config file's directory", () => {
    const { calls } = swarm('-d', 'pass.json');
    expect(calls[0].spec).toBe(path.join(dir, 'test/a.js'));
  });

  it('runs each task on one capability and uses all of them', () => {
    const { code, calls } = swarm(
      '-c',
      'config/multi.conf.js',
      '-d',
      'pass.json',
      '--max-workers',
      '2',
    );
    expect(code).toBe(0);
    expect(calls.map((c) => c.browsers).sort()).toEqual([['chrome'], ['firefox']]);
  });

  it('loads a TypeScript config', () => {
    const { output } = swarm('-c', 'config/typed.conf.ts', '-d', 'pass.json');
    expect(output).toContain('Total tasks: 2');
  });

  it('reads only WDR_* defaults from .env', () => {
    // Mode=fail would fail the tasks if it reached them
    write('noMode.json', '[{"Username":"a"},{"Username":"b"}]');
    write('.env', 'WDR_DATA=noMode.json\nMode=fail');
    const { code, calls } = swarm();
    fs.rmSync(path.join(dir, '.env'));
    expect(code).toBe(0);
    expect(calls).toHaveLength(2);
  });
});
