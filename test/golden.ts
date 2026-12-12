import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Compares `value` with test/fixtures/golden/<name>.json, so a refactor can't change
 * what goes out without it showing in the diff. After a change that is meant to
 * alter it: `UPDATE_GOLDEN=1 npm test`, then read the diff of the .json files.
 */
export function golden(name: string, value: unknown): void {
  const file = new URL(`./fixtures/golden/${name}.json`, import.meta.url);
  const actual = JSON.parse(JSON.stringify(value)) as unknown;
  if (process.env.UPDATE_GOLDEN) {
    writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  assert.ok(existsSync(file), `${name}.json is missing: run with UPDATE_GOLDEN=1 once`);
  assert.deepEqual(actual, JSON.parse(readFileSync(file, "utf8")), `${name} changed (UPDATE_GOLDEN=1 if that's intended)`);
}
