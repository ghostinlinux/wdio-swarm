/**
 * inputGuards.ts
 *
 * Data files and results files are often passed around, so neither may decide
 * what code runs: columns become environment variables of the worker, and the
 * specs in a results file are executed.
 */

import fs from 'fs';
import path from 'path';

/**
 * Variables that can make Node, WebdriverIO, a browser driver or the OS load
 * other code, plus the ones wdio-swarm sets itself. NODE_ENV is harmless.
 * A denylist can't be complete: data files should still come from a trusted source.
 */
const RESERVED_COLUMNS = [
  'NODE_(?!ENV$).*|TSX_.*|TS_NODE_.*|TSCONFIG_PATH|ESBUILD_.*|BASH_ENV|BASH_FUNC_.*|BASHOPTS|SHELLOPTS|PS4|SHELL',
  'LD_.*|DYLD_.*|OPENSSL_.*|PATH|PATHEXT|COMSPEC|SYSTEMROOT|HOME|TMPDIR|TEMP|TMP|PROGRAMFILES.*',
  'XDG_.*|USERPROFILE|(LOCAL)?APPDATA|GCONV_PATH|GIT_(SSH|EXEC|CONFIG|EXTERNAL).*',
  'JAVA_HOME|_?JAVA_(TOOL_)?OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH|ANDROID_HOME|ANDROID_SDK_ROOT',
  'PYTHON(PATH|HOME|STARTUP)|PERL5.*|RUBYOPT|RUBYLIB|CHROME_PATH|PUPPETEER_.*',
  'WDIO_.*|WDR_.*|APPIUM_HOME|EDGE_BINARY_PATH|(CHROME|GECKO|EDGE|SAFARI|WEB)DRIVER_.*',
].join('|');

/** Environment variable names are only case-insensitive on Windows. */
export function isReservedColumn(name: string, platform: string = process.platform): boolean {
  // The OS splits "NAME=value" at the first "=", so such a name would set another variable
  if (/[=\0]/.test(name)) return true;
  // npm_config_* and *_proxy are read in any case on every platform
  if (/^npm_|_proxy$/i.test(name)) return true;
  return new RegExp(`^(${RESERVED_COLUMNS})$`, platform === 'win32' ? 'i' : '').test(name);
}

export function assertSafeColumns(rows: any[]): void {
  const columns = new Set(rows.flatMap((row) => Object.keys(row ?? {})));
  const reserved = [...columns].filter((name) => isReservedColumn(name));
  if (reserved.length > 0) {
    throw new Error(
      `Data column(s) ${reserved.join(', ')} would override environment variables that control how tests run. Rename them.`,
    );
  }
}

/** Like fs.realpathSync, but null if the path doesn't exist. */
function realpath(file: string): string | null {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
}

/**
 * Throws unless every spec is one of the trusted ones (which may be globs) or
 * an existing file inside one of the given directories, symlinks resolved.
 */
export function assertSafeRerunSpecs(specs: string[], trusted: string[], roots: string[]): void {
  const trustedPaths = new Set(trusted.map((spec) => path.resolve(spec)));
  const realRoots = roots.map(realpath).filter((root) => root !== null);

  for (const spec of new Set(specs)) {
    if (trustedPaths.has(path.resolve(spec))) continue;
    const file = realpath(path.resolve(spec));
    const isInside = realRoots.some((root) => file?.startsWith(root.replace(/[\\/]?$/, path.sep)));
    if (!isInside) {
      throw new Error(
        `Refusing to re-run "${spec}": it is not in your config and not a file inside this project. If you ran it with --spec, pass the same --spec again.`,
      );
    }
  }
}
