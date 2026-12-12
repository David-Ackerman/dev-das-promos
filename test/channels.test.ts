import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHANNELS } from "../src/channels/index.ts";
import { whatsapp } from "../src/channels/whatsapp.ts";
import { mockFetch, testConfig } from "./helpers.ts";

const X_KEYS = { X_API_KEY: "a", X_API_SECRET: "b", X_ACCESS_TOKEN: "c", X_ACCESS_TOKEN_SECRET: "d" };
const EVOLUTION = { WHATSAPP_MODE: "evolution", WHATSAPP_GROUP_IDS: "1@g.us", EVOLUTION_API_URL: "https://evo.test", EVOLUTION_API_KEY: "e", EVOLUTION_INSTANCE: "promos" };

describe("channel adapters", () => {
  it("keep the keys already saved in publications and links, in sending order", () => {
    assert.deepEqual(CHANNELS.map((c) => c.key), ["telegram", "whatsapp", "x"]);
  });

  it("can do what their mode promises", () => {
    const setups: Record<string, string>[] = [{}, { ...EVOLUTION, X_MODE: "thread", ...X_KEYS }, { ...EVOLUTION, X_MODE: "link", ...X_KEYS }, { WHATSAPP_MODE: "off", X_MODE: "off", TELEGRAM_GROUP_IDS: "" }];
    const modes = setups.map((env) => {
      const cfg = testConfig(env);
      return CHANNELS.map((c) => {
        const mode = c.mode(cfg);
        if (mode === "auto") assert.ok(c.send, `${c.key} sends`);
        if (mode === "manual") assert.ok(c.shareButton && c.targets(cfg).length === 1, `${c.key} has one button`);
        return mode;
      });
    });
    assert.deepEqual(modes, [["auto", "manual", "manual"], ["auto", "auto", "auto"], ["auto", "auto", "auto"], ["off", "off", "off"]]);
  });

  it("WhatsApp's health check says how to fix a lost session, and only looks at Evolution", async (t) => {
    const logs: string[] = [];
    let state = "open";
    const f = mockFetch([["/instance/connectionState/", () => ({ instance: { state } })], ["/instance/connect/", () => ({})]]);
    try {
      assert.equal(await whatsapp.healthCheck!(testConfig(EVOLUTION), (m) => void logs.push(m)), undefined);
      assert.deepEqual(logs, ["WhatsApp (Evolution): connected"]);
      assert.equal(await whatsapp.healthCheck!(testConfig(), () => {}), undefined);
      assert.equal(f.calls.length, 1, "share mode has no session to check");

      state = "connecting";
      t.mock.timers.enable({ apis: ["setTimeout"] });
      let problem: string | undefined;
      const checking = whatsapp.healthCheck!(testConfig(EVOLUTION), () => {}).then((p) => (problem = p ?? "none"));
      while (!problem) {
        await new Promise((r) => setImmediate(r));
        t.mock.timers.tick(1_500);
      }
      await checking;
      assert.match(problem, /^WhatsApp desconectado do servidor: abra https:\/\/evo\.test\/manager .* \(estado: connecting\)$/);
    } finally {
      f.restore();
    }
  });
});
