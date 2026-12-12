import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ALL_TASKS } from "../src/ai/tasks.ts";
import { CHANNELS } from "../src/channels/index.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const list = (path: string) => readdirSync(new URL(`../${path}`, import.meta.url));

describe("docs/ARCHITECTURE.md keeps up with the code", () => {
  const doc = read("docs/ARCHITECTURE.md");
  const missing = (names: string[]) => names.filter((n) => !new RegExp(`(?<![\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(doc));

  it("mentions every workflow", () => {
    assert.deepEqual(missing(list(".github/workflows").filter((f) => f.endsWith(".yml"))), []);
  });
  it("mentions every Worker cron", () => {
    const crons = [...read("wrangler.toml").match(/^crons = \[(.*)\]/m)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(crons.length >= 4);
    assert.deepEqual(crons.filter((c) => !doc.includes(`\`${c}\``)), []);
  });
  it("describes every channel", () => {
    assert.deepEqual(CHANNELS.map((c) => c.key).filter((k) => !doc.includes(`| \`${k}\` |`)), []);
  });
  it("describes every AI task", () => {
    assert.deepEqual(ALL_TASKS.map((t) => t.name).filter((n) => !doc.includes(`| \`${n}\` |`)), []);
  });
  it("mentions every table", () => {
    const tables = list("migrations").flatMap((f) => [...read(`migrations/${f}`).matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi)].map((m) => m[1]!));
    assert.ok(tables.length >= 12);
    assert.deepEqual(missing(tables), []);
  });
});
