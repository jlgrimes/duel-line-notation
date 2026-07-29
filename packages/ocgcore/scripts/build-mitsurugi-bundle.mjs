import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const lock = JSON.parse(await readFile(resolve(packageRoot, "mitsurugi-data.lock.json"), "utf8"));

const cardScriptsRoot = process.env.CARD_SCRIPTS_ROOT;
const babelCdbRoot = process.env.BABEL_CDB_ROOT;
if (!cardScriptsRoot || !babelCdbRoot) {
  throw new Error("Set CARD_SCRIPTS_ROOT and BABEL_CDB_ROOT to pinned Project Ignis checkouts.");
}

function gitRevision(root) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

function requireRevision(label, root, expected) {
  const actual = gitRevision(root);
  if (actual !== expected) {
    throw new Error(`${label} is at ${actual}; expected pinned revision ${expected}.`);
  }
}

requireRevision("CardScripts", cardScriptsRoot, lock.cardScripts.commit);
requireRevision("BabelCDB", babelCdbRoot, lock.cardDatabase.commit);

const cardCodes = [
  12210097,
  13332685,
  17954937,
  18176525,
  19899073,
  40543231,
  45171524,
  49604192,
  49721684,
  55397172,
  76725398,
  76948970,
  81560239,
  82782870,
];

const frameworkScripts = [
  "archetype_setcode_constants.lua",
  "card_counter_constants.lua",
  "cards_specific_functions.lua",
  "chain.lua",
  "constant.lua",
  "debug_utility.lua",
  "deprecated_functions.lua",
  "proc_equip.lua",
  "proc_fusion.lua",
  "proc_fusion_spell.lua",
  "proc_gemini.lua",
  "proc_link.lua",
  "proc_maximum.lua",
  "proc_normal.lua",
  "proc_pendulum.lua",
  "proc_persistent.lua",
  "proc_ritual.lua",
  "proc_rush.lua",
  "proc_skill.lua",
  "proc_spirit.lua",
  "proc_synchro.lua",
  "proc_union.lua",
  "proc_unofficial.lua",
  "proc_workaround.lua",
  "proc_xyz.lua",
  "utility.lua",
];

function scriptPath(name) {
  if (name === "proc_unofficial.lua") return resolve(cardScriptsRoot, "unofficial", name);
  if (/^c\d+\.lua$/.test(name)) return resolve(cardScriptsRoot, "official", name);
  return resolve(cardScriptsRoot, name);
}

async function readScript(name) {
  const source = await readFile(scriptPath(name), "utf8");
  return {
    name,
    sha256: createHash("sha256").update(source).digest("hex"),
    source,
  };
}

function unpackSetcodes(value) {
  let packed = BigInt(value);
  const setcodes = [];
  while (packed > 0n) {
    const setcode = Number(packed & 0xffffn);
    if (setcode !== 0) setcodes.push(setcode);
    packed >>= 16n;
  }
  return setcodes;
}

const database = new DatabaseSync(resolve(babelCdbRoot, "cards.cdb"), { readOnly: true });
const placeholders = cardCodes.map(() => "?").join(",");
const rows = database.prepare(`
  SELECT d.id, t.name, t.desc,
    t.str1, t.str2, t.str3, t.str4, t.str5, t.str6, t.str7, t.str8,
    t.str9, t.str10, t.str11, t.str12, t.str13, t.str14, t.str15, t.str16,
    d.alias, d.setcode, d.type, d.atk, d.def, d.level, d.race, d.attribute
  FROM datas d
  JOIN texts t ON t.id = d.id
  WHERE d.id IN (${placeholders})
  ORDER BY d.id
`).all(...cardCodes);
database.close();

if (rows.length !== cardCodes.length) {
  throw new Error(`Expected ${cardCodes.length} Mitsurugi cards, found ${rows.length}.`);
}

const cards = rows.map((row) => ({
  code: Number(row.id),
  name: String(row.name),
  description: String(row.desc),
  effectStrings: Array.from({ length: 16 }, (_, index) => String(row[`str${index + 1}`])),
  alias: Number(row.alias),
  setcodes: unpackSetcodes(row.setcode),
  type: Number(row.type),
  attack: Number(row.atk),
  defense: Number(row.def),
  level: Number(row.level),
  race: Number(row.race),
  attribute: Number(row.attribute),
  leftScale: 0,
  rightScale: 0,
  linkMarker: 0,
}));

const scriptNames = [
  ...frameworkScripts,
  ...cardCodes.map((code) => `c${code}.lua`),
];
const scripts = await Promise.all(scriptNames.map(readScript));

const bundle = {
  schemaVersion: 1,
  id: "mitsurugi-foundation-v1",
  label: "Mitsurugi foundation",
  bootstrapCardCode: 40543231,
  baseScripts: ["constant.lua", "utility.lua"],
  sources: {
    cardScripts: lock.cardScripts,
    cardDatabase: lock.cardDatabase,
  },
  cards,
  scripts,
};

const outputDirectory = resolve(repositoryRoot, "public", "ocgcore");
await mkdir(outputDirectory, { recursive: true });
await writeFile(
  resolve(outputDirectory, "mitsurugi-foundation-v1.json"),
  `${JSON.stringify(bundle, null, 2)}\n`,
);
await copyFile(
  resolve(cardScriptsRoot, "COPYING"),
  resolve(outputDirectory, "COPYING.CardScripts"),
);

console.log(`Wrote ${cards.length} cards and ${scripts.length} scripts to public/ocgcore/mitsurugi-foundation-v1.json.`);
