import path from 'path';
import { pathToFileURL } from 'url';
import { tsImport } from 'tsx/esm/api';

/**
 * Loads a WebdriverIO configuration file dynamically (JavaScript or TypeScript).
 *
 * @param {string} configPath - Relative or absolute path to the wdio.conf.js file.
 * @returns {Promise<any>} The parsed configuration object.
 */
export async function loadConfig(configPath: string): Promise<any> {
  const importPath = pathToFileURL(path.resolve(process.cwd(), configPath)).href;
  try {
    const module = await tsImport(importPath, import.meta.url);
    return module.config || module.default?.config || module;
  } catch (err: any) {
    console.error(`Failed to load WebdriverIO configuration from ${importPath}`);
    throw err;
  }
}
