# wdio-swarm 🐝

[![npm version](https://img.shields.io/npm/v/wdio-swarm.svg?style=flat-square)](https://www.npmjs.com/package/wdio-swarm)
[![npm downloads](https://img.shields.io/npm/dm/wdio-swarm.svg?style=flat-square)](https://www.npmjs.com/package/wdio-swarm)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg?style=flat-square)](https://opensource.org/licenses/ISC)
[![TypeScript](https://img.shields.io/badge/TypeScript-Ready-blue?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)

**wdio-swarm** is a high-performance, data-driven orchestration layer for WebdriverIO. It enables massive parallelization at the **data level**, allowing you to execute a single specification across hundreds of data rows simultaneously — something native WebdriverIO cannot do out of the box.

---

## 🚀 Key Features

*   **⚡ Data-Level Parallelism**: Distribute Excel/CSV/JSON rows across multiple workers instantly.
*   **🛠 No-Config Integration**: Works with your existing `wdio.conf.js` without any modifications.
*   **🧩 Smart Orchestration**: Advanced task queuing with `spec-first` or `user-first` strategies.
*   **🛡 Enterprise Resiliency**: Built-in retry logic, task timeouts, and selective re-running of failed tasks.
*   **🔍 Runtime Filtering**: Execute specific subsets of data using powerful CLI filters.
*   **🚫 Per-Row Spec Exclusion**: Skip chosen specs for chosen users with an [`ExcludeSpecs`](#per-row-spec-exclusion) column.
*   **📦 Type-Safe**: Written in 100% TypeScript for reliable, type-safe automation.

---

## 📖 Table of Contents
- [Installation](#-installation)
- [How it Works](#-how-it-works)
- [Quick Start](#-quick-start)
- [Per-Row Spec Exclusion (`ExcludeSpecs`)](#per-row-spec-exclusion)
- [CLI Reference](#-cli-reference)
- [.env Integration](#-env-integration)

---

## 📥 Installation

```bash
npm install wdio-swarm @wdio/cli
```

Requires Node.js 20.12 or newer and WebdriverIO 8 or newer. WebdriverIO 9 is
recommended: on recent Node versions (seen on Node 26), WebdriverIO 8 can exit
with `0` without running any test while it downloads Chromedriver, and the swarm
then reports that task as passed.

### Upgrading from 2.x

*   **Failed tests now fail the command.** 2.x always exited `0`, so a CI job that was green may turn red.
*   **Each task runs on one capability.** 2.x ran every task on every capability in your config. To cover several browsers with the same data, run the swarm once per browser with a separate config.
*   **Specs in your config resolve from the config file's folder**, as in WebdriverIO itself. 2.x used the current directory.
*   **`WDR_*` values in `.env` now take effect.** 2.x ignored them. Other variables in the file are left to your project.
*   **Some column names are rejected**, see [Reserved column names](#reserved-column-names).
*   **`@wdio/cli` is a peer dependency**, so your project chooses its version.

---

## 🧠 How it Works

Native WebdriverIO parallelizes at the **spec file** level. If you have 1 spec and 100 rows of data, WDIO runs them sequentially. 

**wdio-swarm** modifies this behavior:
1. It parses your data source (Excel, CSV, or JSON).
2. It breaks every row into a unique "Task."
3. It "swarms" your available devices/workers, injecting row data into each process.

> **Result:** 1 Spec + 100 Rows = 100 Parallel Executions (limited only by your `maxInstances`).

---

## ⚡ Quick Start

### 1. Prepare your Data
Create a data file (`data.xlsx`, `data.csv`, or `data.json`). Column headers represent the environment variables injected into your tests.

| Username   | Role  | Region |
|------------|-------|--------|
| user_001   | admin | US     |
| user_002   | basic | EU     |

> **Note:** You can name your data file anything you like (e.g., `members.xlsx` or `prod_data.json`). The filename `data.xlsx` used in these examples is just a placeholder.

### 2. Update your Spec
Use the `resolveData` helper to bridge the gap between local development and swarm execution.

```typescript
import { resolveData } from 'wdio-swarm';

describe('Login Suite', () => {
    it('should login user', async () => {
        // Reads 'Username' from current data file, or 'DEFAULT_USER' from .env
        const user = resolveData('Username', 'DEFAULT_USER');
        
        // ... your test logic
    });
});
```

### 3. Run the Swarm
```bash
npx wdio-swarm --config config/wdio.conf.js --data data.xlsx
```

---

---

## ⚙️ Advanced Usage

### Execution Strategies
*   `spec-first` (Default): Finish all data rows for Spec A, then move to Spec B.
*   `user-first`: Run all applicable specs for User 1, then all for User 2.

```bash
# Run all specs for User 1 before moving to User 2
npx wdio-swarm -c wdio.conf.js -d data.xlsx --strategy user-first
```

### Selective Re-runs
If only a few tasks fail, re-run only the failures without re-reading the original data file.

```bash
# Save results
npx wdio-swarm -c wdio.conf.js -d data.xlsx --output results.json

# Re-run ONLY the failures
npx wdio-swarm -c wdio.conf.js --rerun-failed results.json
```

### Runtime Filtering
Filter your target data dynamically without editing the file.

```bash
# Run only 'admin' users in the 'US' region
npx wdio-swarm -c wdio.conf.js -d data.xlsx --filter "Role=admin" --filter "Region=US"
```

### Reserved Column Names
Columns become environment variables, so names that change how Node, WebdriverIO
or a browser driver runs are rejected with an error: `PATH`, `HOME`, `NODE_*`
(except `NODE_ENV`), `NPM_*`, `LD_*`, `WDIO_*`, `WDR_*`, `CHROMEDRIVER_*`,
`JAVA_HOME`, `ANDROID_HOME` and similar. Rename the column to fix it. The list
can't cover every tool, so only use data files you trust.

`--rerun-failed` applies the same check, and only runs specs that are listed in
your config, passed with `--spec`, or located inside your project.

### Per-Row Spec Exclusion
`--filter` drops whole rows before specs are assigned, so it can't express "this
one feature spec doesn't apply to this one user." Add an `ExcludeSpecs` column
to your data file instead — a comma-separated list of spec filename fragments
that row should skip. Every other row still runs every spec as usual.

| Username   | Role  | ExcludeSpecs                  |
|------------|-------|--------------------------------|
| user_001   | admin | -                              |
| user_002   | basic | premiumFeature.test.js         |
| user_003   | admin | -                               |

Here `user_002` is excluded from `premiumFeature.test.js` but still runs every
other spec. An empty cell or `-` excludes nothing.

Each entry matches any part of the spec's path, and upper/lower case matters:
`login.test.js` also excludes `admin-login.test.js`, and `stores/` excludes the
whole folder. Add the folder (`auth/login.test.js`) to be more specific.

---

## 🛠 CLI Reference

| Option | Description | Environment Variable | Default |
| :--- | :--- | :--- | :--- |
| `-c, --config` | **Required.** Path to your WebdriverIO config. | - | - |
| `-d, --data` | Path to data source (.xlsx, .csv, .json). | `WDR_DATA` | - |
| `--env-file` | Load environment variables from this file instead of `.env`. | - | `.env` |
| `-s, --spec` | Run a specific spec file (overrides config). | - | - |
| `--strategy` | Task queuing strategy (`spec-first` \| `user-first`). | `WDR_STRATEGY` | `spec-first` |
| `--limit` | Only process the first N rows of data. | `WDR_LIMIT` | - |
| `--skip` | Skip the first N rows of data. | `WDR_SKIP` | `0` |
| `--filter` | Filter by `Column=Value` (Repeatable). | `WDR_FILTER` | - |
| `--retries` | Number of retries for failed tasks. | `WDR_RETRIES` | `0` |
| `--task-timeout`| Max time in seconds for a single worker. | `WDR_TASK_TIMEOUT` | - |
| `--output` | Path to save JSON results. | `WDR_OUTPUT` | - |
| `--max-workers` | Hard cap on concurrent workers, regardless of `maxInstances`. | `WDR_MAX_WORKERS` | - |
| `--rerun-failed` | Re-run failures from a results file. | - | - |

---

## 🔐 .env Integration

These CLI flags can be pre-configured in your `.env` file or environment using the `WDR_` prefix.

| Option | .env / Environment Variable |
| :--- | :--- |
| `--data` | `WDR_DATA` |
| `--strategy` | `WDR_STRATEGY` |
| `--limit` | `WDR_LIMIT` |
| `--skip` | `WDR_SKIP` |
| `--filter` | `WDR_FILTER` |
| `--retries` | `WDR_RETRIES` |
| `--task-timeout`| `WDR_TASK_TIMEOUT` |
| `--output` | `WDR_OUTPUT` |
| `--max-workers` | `WDR_MAX_WORKERS` |

```bash
# Example .env file
WDR_DATA=data/users.xlsx
WDR_STRATEGY=user-first
WDR_RETRIES=2
WDR_TASK_TIMEOUT=300
```

### One file per environment

Use `--env-file` to pick another file, whatever it is called:

```bash
npx wdio-swarm -c wdio.conf.js --env-file .env.staging
npx wdio-swarm -c wdio.conf.js --env-file .env.production
```

| | Default `.env` | `--env-file <path>` |
| :--- | :--- | :--- |
| `WDR_*` settings | Loaded | Loaded |
| All other variables | Left to your project | Loaded, and available in your config and specs |
| File is missing | Ignored | Error |

Variables already set in the terminal or by your CI always win over the file. If
your config picks its own file, for example with `APP_ENV=staging`, that keeps
working: the workers inherit your environment.

## 📊 Reporter Output Isolation

wdio-swarm runs many `wdio run` processes concurrently, one per task. If your
`wdio.conf.js` configures a file-based reporter (allure, json, junit, ...) with
a static `outputDir`, wdio-swarm automatically detects it and isolates each
worker's results into a `run-<pid>` subdirectory, then merges them back
together once the whole swarm run finishes — no changes needed in your
`wdio.conf.js`.

If your config already separates workers with ``outputDir: `./dir/run-${process.pid}` ``,
those folders are merged into `./dir` as well, so you don't need a hook for it.
Generate the report after `wdio-swarm` has exited, not from a WebdriverIO hook.

## 🚦 Exit Codes

`wdio-swarm` exits with `0` only if every task passed. It exits with `1` if any
task failed, timed out or crashed, or if the config, data or results file could
not be read, so a CI job fails when your tests do.

## 📱 Multiple Capabilities

Capabilities form a shared pool. Each task (one spec with one data row) runs on
one of them, whichever is free, and tasks are spread across all of them.

## ⚖️ Concurrency Cap

Worker count is normally driven by `maxInstances`/capabilities in your
`wdio.conf.js`, but that math can add up fast. Pass `--max-workers` to put a
hard ceiling on concurrent OS processes — useful for matching your device
grid's concurrency quota or just not overwhelming your machine.

```bash
npx wdio-swarm -c wdio.conf.js -d data.xlsx --max-workers 10
```

## 📦 NPM Script Usage

You can also configure wdio-swarm as an npm script for easier execution.

Add Script to package.json
```bash
"scripts": {
  "wdio-swarm:run:android": "wdio-swarm --config config/wdio.conf.js"
}
```
Run with Data File [Any CLI options you can choose]
```bash
npm run wdio-swarm:run:android -- --data data.xlsx
```
---

## 📄 License
ISC © [Pratik Kumar](https://github.com/ghostinlinux)
