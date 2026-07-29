export const MITSURUGI_BUNDLE_PATH = "/ocgcore/mitsurugi-foundation-v1.json";

export interface OcgcoreCardRecord {
  code: number;
  name: string;
  description: string;
  effectStrings: string[];
  alias: number;
  setcodes: number[];
  type: number;
  attack: number;
  defense: number;
  level: number;
  race: number;
  attribute: number;
  leftScale: number;
  rightScale: number;
  linkMarker: number;
}

export interface OcgcoreLuaScript {
  name: string;
  sha256: string;
  source: string;
}

export interface MitsurugiCardBundle {
  schemaVersion: 1;
  id: string;
  label: string;
  bootstrapCardCode: number;
  baseScripts: string[];
  sources: {
    cardScripts: {
      repository: string;
      commit: string;
      license: string;
    };
    cardDatabase: {
      repository: string;
      commit: string;
      license: string | null;
    };
  };
  cards: OcgcoreCardRecord[];
  scripts: OcgcoreLuaScript[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Mitsurugi bundle field ${key} must be a non-empty string.`);
  }
  return value;
}

function requireInteger(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`Mitsurugi bundle field ${key} must be a safe integer.`);
  }
  return value;
}

function parseCard(value: unknown): OcgcoreCardRecord {
  if (!isRecord(value)) throw new Error("Mitsurugi bundle contains an invalid card record.");
  const setcodes = value.setcodes;
  if (!Array.isArray(setcodes) || !setcodes.every((setcode) => Number.isInteger(setcode) && setcode > 0 && setcode <= 0xffff)) {
    throw new Error(`Mitsurugi card ${String(value.code)} has invalid setcodes.`);
  }
  if (!Array.isArray(value.effectStrings) || value.effectStrings.length !== 16
    || !value.effectStrings.every((text) => typeof text === "string")) {
    throw new Error(`Mitsurugi card ${String(value.code)} has invalid effect strings.`);
  }
  return {
    code: requireInteger(value, "code"),
    name: requireString(value, "name"),
    description: requireString(value, "description"),
    effectStrings: [...value.effectStrings] as string[],
    alias: requireInteger(value, "alias"),
    setcodes: [...setcodes] as number[],
    type: requireInteger(value, "type"),
    attack: requireInteger(value, "attack"),
    defense: requireInteger(value, "defense"),
    level: requireInteger(value, "level"),
    race: requireInteger(value, "race"),
    attribute: requireInteger(value, "attribute"),
    leftScale: requireInteger(value, "leftScale"),
    rightScale: requireInteger(value, "rightScale"),
    linkMarker: requireInteger(value, "linkMarker"),
  };
}

function parseScript(value: unknown): OcgcoreLuaScript {
  if (!isRecord(value)) throw new Error("Mitsurugi bundle contains an invalid Lua script.");
  const sha256 = requireString(value, "sha256");
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`Lua script ${String(value.name)} has an invalid SHA-256 digest.`);
  }
  return {
    name: requireString(value, "name"),
    sha256,
    source: requireString(value, "source"),
  };
}

export function parseMitsurugiCardBundle(value: unknown): MitsurugiCardBundle {
  if (!isRecord(value) || value.schemaVersion !== 1) {
    throw new Error("Unsupported Mitsurugi card bundle schema.");
  }
  if (!Array.isArray(value.cards) || !Array.isArray(value.scripts) || !Array.isArray(value.baseScripts)) {
    throw new Error("Mitsurugi bundle must include cards, scripts, and baseScripts arrays.");
  }
  if (!value.baseScripts.every((name) => typeof name === "string" && name.length > 0)) {
    throw new Error("Mitsurugi bundle contains an invalid base script name.");
  }
  if (!isRecord(value.sources) || !isRecord(value.sources.cardScripts) || !isRecord(value.sources.cardDatabase)) {
    throw new Error("Mitsurugi bundle source provenance is missing.");
  }

  const cards = value.cards.map(parseCard);
  const scripts = value.scripts.map(parseScript);
  const cardCodes = new Set(cards.map((card) => card.code));
  const scriptNames = new Set(scripts.map((script) => script.name));
  const bootstrapCardCode = requireInteger(value, "bootstrapCardCode");
  if (cardCodes.size !== cards.length || scriptNames.size !== scripts.length) {
    throw new Error("Mitsurugi bundle contains duplicate card codes or script names.");
  }
  if (!cardCodes.has(bootstrapCardCode) || !scriptNames.has(`c${bootstrapCardCode}.lua`)) {
    throw new Error("Mitsurugi bundle bootstrap card data or script is missing.");
  }
  for (const name of value.baseScripts) {
    if (!scriptNames.has(name)) throw new Error(`Mitsurugi base script ${name} is missing.`);
  }

  const cardScripts = value.sources.cardScripts;
  const cardDatabase = value.sources.cardDatabase;
  const databaseLicense = cardDatabase.license;
  if (databaseLicense !== null && typeof databaseLicense !== "string") {
    throw new Error("Mitsurugi card database license must be a string or null.");
  }

  return {
    schemaVersion: 1,
    id: requireString(value, "id"),
    label: requireString(value, "label"),
    bootstrapCardCode,
    baseScripts: [...value.baseScripts] as string[],
    sources: {
      cardScripts: {
        repository: requireString(cardScripts, "repository"),
        commit: requireString(cardScripts, "commit"),
        license: requireString(cardScripts, "license"),
      },
      cardDatabase: {
        repository: requireString(cardDatabase, "repository"),
        commit: requireString(cardDatabase, "commit"),
        license: databaseLicense,
      },
    },
    cards,
    scripts,
  };
}

export async function loadMitsurugiCardBundle(
  fetcher: typeof fetch = globalThis.fetch,
): Promise<MitsurugiCardBundle> {
  const response = await fetcher(MITSURUGI_BUNDLE_PATH);
  if (!response.ok) {
    throw new Error(`Could not load the Mitsurugi card bundle (HTTP ${response.status}).`);
  }
  return parseMitsurugiCardBundle(await response.json());
}
