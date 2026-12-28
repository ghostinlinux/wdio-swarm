import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { assertSafeColumns, assertSafeRerunSpecs, isReservedColumn } from '../src/inputGuards.js';

describe('assertSafeColumns', () => {
  it('rejects columns that control how tests run, in any row', () => {
    const names = [
      ...['NODE_OPTIONS', 'PATH', 'LD_PRELOAD', 'CHROMEDRIVER_PATH', 'npm_config_x'],
      ...['ESBUILD_BINARY_PATH', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JAVA_HOME', 'ANDROID_HOME'],
    ];
    for (const name of names) {
      expect(() => assertSafeColumns([{ Username: 'a' }, { [name]: 'x' }])).toThrow(name);
    }
  });

  it('accepts ordinary columns and rows without data', () => {
    const row = {
      Username: 'a',
      NODE_ENV: 'qa',
      ENV: 'qa',
      ANDROID_VERSION: '16',
      Region: 'EU',
      ExcludeSpecs: '',
    };
    expect(() => assertSafeColumns([row, undefined])).not.toThrow();
  });

  it('rejects names that would be read as another variable', () => {
    expect(isReservedColumn('PATH=/evil:')).toBe(true);
    expect(isReservedColumn('https_proxy', 'linux')).toBe(true);
    expect(isReservedColumn('NPM_CONFIG_X', 'linux')).toBe(true);
  });

  it('ignores case only on Windows', () => {
    expect(isReservedColumn('Path', 'win32')).toBe(true);
    expect(isReservedColumn('Path', 'linux')).toBe(false);
  });
});

describe('assertSafeRerunSpecs', () => {
  let dir: string;
  let project: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdio-swarm-guards-'));
    project = path.join(dir, 'project');
    fs.mkdirSync(project);
    fs.mkdirSync(path.join(dir, 'project-evil'));
    fs.writeFileSync(path.join(project, 'a.js'), '');
    fs.writeFileSync(path.join(dir, 'project-evil', 'b.js'), '');
    fs.symlinkSync(path.join(dir, 'project-evil', 'b.js'), path.join(project, 'link.js'));
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const check = (spec: string, trusted: string[] = []) =>
    assertSafeRerunSpecs([spec], trusted, [project]);

  it('accepts files in the project and specs from the config, globs included', () => {
    expect(() => check(path.join(project, 'a.js'))).not.toThrow();
    expect(() => check('../shared/*.js', ['../shared/*.js'])).not.toThrow();
  });

  it('rejects files outside, symlinks to them, and unknown globs', () => {
    const outside = [
      path.join(dir, 'project-evil', 'b.js'),
      path.join(project, '..', 'project-evil', 'b.js'),
      path.join(project, 'link.js'),
      path.join(project, '{.,x}.', 'project-evil', 'b.js'),
      path.join(project, '*.js'),
    ];
    for (const spec of outside) expect(() => check(spec)).toThrow('Refusing');
  });
});
