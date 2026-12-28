import { describe, it, expect, afterEach } from 'vitest';
import { patchConfig } from '../src/configPatcher.js';
import fs from 'fs';

describe('configPatcher', () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('returns null when there is nothing to patch', () => {
    const result = patchConfig('wdio.conf.js', {
      capabilities: [{ browserName: 'chrome' }],
      reporters: ['spec', ['allure', {}]],
    });
    expect(result).toBeNull();
  });

  it('writes a wrapper config and reports every outputDir found', () => {
    const result = patchConfig('wdio.conf.js', {
      reporters: [
        ['allure', { outputDir: './reports/allure-results' }],
        ['json', { outputDir: './reports/json-results' }],
        'spec',
      ],
    });

    expect(result).not.toBeNull();
    tempDir = result!.tempDir;
    const patchedPath = result!.patchedConfigPath;
    if (process.platform !== 'win32') expect(fs.statSync(tempDir).mode & 0o777).toBe(0o700);
    expect(result!.outputDirs).toEqual(['./reports/allure-results', './reports/json-results']);
    expect(fs.existsSync(patchedPath)).toBe(true);

    const source = fs.readFileSync(patchedPath, 'utf-8');
    expect(source).toContain('getIsolatedOutputDir');
    expect(source).toContain('export const config');
  });
});
