import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * The Cloudflare Worker has no node:* modules, TCP driver or native libraries. Node runs the
 * same files happily, so without this test a wrong import is only found after a deploy.
 */
const ROOT = new URL("../", import.meta.url);
const FORBIDDEN_FILES = ["src/db-node.ts", "src/jobs/image-tools.ts", "src/jobs/cutout.ts", "src/jobs/brand-art.ts", "src/jobs/social-art.ts", "src/jobs/social-source.ts", "src/video.ts"];
const FORBIDDEN_PACKAGES = ["postgres", "sharp", "onnxruntime-node"];

/** What a file really loads: `import type` / `export type` disappear when it runs. */
export function importsOf(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm)) out.push(m[1]!);
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]!);
  return out;
}

function problem(specifier: string, file: string): string | undefined {
  if (specifier.startsWith("node:")) return specifier;
  if (FORBIDDEN_PACKAGES.includes(specifier.split("/")[0]!)) return specifier;
  return FORBIDDEN_FILES.includes(file) ? file : undefined;
}

/** Every file reachable from `entry`, and the imports that can't run in the Worker. */
function walk(entry: string): { files: Set<string>; problems: string[] } {
  const files = new Set<string>();
  const problems: string[] = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of importsOf(readFileSync(new URL(file, ROOT), "utf8"))) {
      const target = spec.startsWith(".") ? new URL(spec, new URL(file, ROOT)).href.slice(ROOT.href.length) : "";
      const bad = problem(spec, target);
      if (bad) problems.push(`${file} imports ${bad}`);
      else if (target) queue.push(target);
    }
  }
  return { files, problems };
}

describe("Worker / Node boundary", () => {
  it("nothing the Worker loads needs Node", () => {
    const { files, problems } = walk("src/worker.ts");
    assert.deepEqual(problems, []);
    for (const f of ["src/http.ts", "src/bot.ts", "src/publish.ts", "src/repo.ts", "src/render.ts"]) assert.ok(files.has(f), `${f} was followed`);
  });

  it("sees every kind of import, and only real ones", () => {
    const source = [
      'import "node:fs";',
      'import {\n  a,\n  type B,\n} from "./multi.ts";',
      'export { c } from "./re-export.ts";',
      'const d = await import("./dynamic.ts");',
      'import type { E } from "./only-a-type.ts";',
      '// import "node:commented";',
    ].join("\n");
    assert.deepEqual(importsOf(source), ["node:fs", "./multi.ts", "./re-export.ts", "./dynamic.ts"]);
    assert.ok(walk("src/jobs/collect.ts").problems.length, "a Node-only entry point is caught");
  });
});
