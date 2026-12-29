/** The repo is public, so a database dump may only leave a workflow encrypted. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const dir = new URL("../.github/workflows/", import.meta.url);

describe("database backups", () => {
  const dumping = readdirSync(dir)
    .map((file) => ({ file, text: readFileSync(new URL(file, dir), "utf8") }))
    .filter((w) => w.text.includes("pg_dump \""));

  it("are uploaded only as .gpg files, and never without a passphrase", () => {
    assert.deepEqual(dumping.map((w) => w.file).sort(), ["backup.yml", "deploy.yml"]);
    for (const { file, text } of dumping) {
      const uploaded = [...text.matchAll(/^\s+path: (\S*dump\S*)$/gm)].map((m) => m[1]!);
      assert.equal(uploaded.length, 1, file);
      assert.ok(uploaded[0]!.endsWith(".gpg"), `${file} uploads ${uploaded[0]}`);
      assert.match(text, /\$\{#PASSPHRASE\}" -lt 20/, file);
    }
  });
});
