import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseMitsurugiCardBundle } from "../src/mitsurugi-card-bundle.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const bundlePath = resolve(repositoryRoot, "public/ocgcore/mitsurugi-foundation-v1.json");

test("versioned Mitsurugi bundle is complete and hash-verified", async () => {
  const bundle = parseMitsurugiCardBundle(JSON.parse(await readFile(bundlePath, "utf8")));

  assert.equal(bundle.id, "mitsurugi-foundation-v1");
  assert.equal(bundle.cards.length, 14);
  assert.equal(bundle.bootstrapCardCode, 40543231);
  assert.deepEqual(bundle.baseScripts, ["constant.lua", "utility.lua"]);
  assert.ok(bundle.cards.every((card) => card.setcodes.includes(0x1bd)));
  assert.match(
    bundle.cards.find((card) => card.code === 40543231)?.effectStrings[0] ?? "",
    /Add 1 "Mitsurugi" monster/,
  );
  assert.ok(bundle.scripts.some((script) => script.name === "c45171524.lua"));
  assert.ok(bundle.scripts.some((script) => script.name === "proc_ritual.lua"));

  for (const script of bundle.scripts) {
    assert.equal(createHash("sha256").update(script.source).digest("hex"), script.sha256, script.name);
  }
});

test("bundle parser rejects missing bootstrap scripts", () => {
  assert.throws(
    () => parseMitsurugiCardBundle({
      schemaVersion: 1,
      id: "broken",
      label: "Broken",
      bootstrapCardCode: 1,
      baseScripts: [],
      sources: {
        cardScripts: { repository: "repo", commit: "commit", license: "license" },
        cardDatabase: { repository: "repo", commit: "commit", license: null },
      },
      cards: [{
        code: 1,
        name: "Card",
        description: "Card text",
        effectStrings: Array.from({ length: 16 }, () => ""),
        alias: 0,
        setcodes: [0x1bd],
        type: 1,
        attack: 0,
        defense: 0,
        level: 1,
        race: 1,
        attribute: 1,
        leftScale: 0,
        rightScale: 0,
        linkMarker: 0,
      }],
      scripts: [],
    }),
    /bootstrap card data or script is missing/,
  );
});
