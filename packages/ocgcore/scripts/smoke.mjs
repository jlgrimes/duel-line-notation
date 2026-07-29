import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = resolve(packageRoot, "dist");
const modulePath = resolve(distRoot, "ocgcore.js");
const wasmPath = resolve(distRoot, "ocgcore.wasm");

const bundlePath = resolve(packageRoot, "../../public/ocgcore/mitsurugi-foundation-v1.json");
const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
const CARD_CODE = bundle.bootstrapCardCode;
const CARD_NAME = bundle.cards.find((card) => card.code === CARD_CODE)?.name;
assert.equal(typeof CARD_NAME, "string", "Mitsurugi bundle bootstrap card is missing");
const LOCATION_DECK = 0x01;
const LOCATION_HAND = 0x02;
const LOCATION_MZONE = 0x04;
const POS_FACEDOWN_DEFENSE = 0x08;
const QUERY_CODE = 0x01;
const MSG_SELECT_IDLECMD = 11;
const MSG_SELECT_EFFECTYN = 12;
const MSG_SELECT_YESNO = 13;
const MSG_SELECT_OPTION = 14;
const MSG_SELECT_CARD = 15;
const MSG_SELECT_CHAIN = 16;
const MSG_SELECT_PLACE = 18;
const MSG_SELECT_POSITION = 19;
const MSG_NEW_TURN = 40;
const MSG_NEW_PHASE = 41;
const SAJI_CODE = 18176525;
const PRAYERS_CODE = 45171524;

let stage = "checking artifacts";
let handle = 0;
let module;
let destroy;
let clearCardData;
let clearScripts;
let clearLog;
let getLog;

function announce(nextStage) {
  stage = nextStage;
  console.log(`[ocgcore smoke] ${nextStage}`);
}

function conciseError(error) {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error && error.stack
    ? error.stack
        .split("\n")
        .filter((line) => !line.includes("/dist/ocgcore.js:1"))
        .slice(0, 8)
        .join("\n")
    : "";
  return `${name}: ${message}${stack ? `\n${stack}` : ""}`;
}

function parsePackets(bytes) {
  const packets = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    assert.ok(offset + 4 <= bytes.byteLength, `Truncated packet header at ${offset}`);
    const packetLength = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
    assert.ok(packetLength >= 1, `Invalid packet length ${packetLength}`);
    const packetEnd = offset + 4 + packetLength;
    assert.ok(packetEnd <= bytes.byteLength, `Packet ending at ${packetEnd} exceeds buffer length ${bytes.byteLength}`);
    const payload = bytes.slice(offset + 4, packetEnd);
    packets.push({ type: payload[0], payload, packetLength });
    offset = packetEnd;
  }
  return packets;
}

function readQueryUint32(bytes, wantedFlag) {
  let offset = 0;
  while (offset + 6 <= bytes.byteLength) {
    const segmentLength = new DataView(bytes.buffer, bytes.byteOffset + offset, 2).getUint16(0, true);
    const segmentEnd = offset + 2 + segmentLength;
    assert.ok(segmentLength >= 4 && segmentEnd <= bytes.byteLength, `Malformed query segment at ${offset}`);
    const flag = new DataView(bytes.buffer, bytes.byteOffset + offset + 2, 4).getUint32(0, true);
    if (flag === wantedFlag) {
      assert.ok(segmentLength >= 8, `Query flag ${wantedFlag} has no uint32 payload`);
      return new DataView(bytes.buffer, bytes.byteOffset + offset + 6, 4).getUint32(0, true);
    }
    if (flag === 0x80000000) break;
    offset = segmentEnd;
  }
  throw new Error(`Query flag ${wantedFlag} was not present`);
}

function uint32Bytes(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

function selectedCardBytes(index) {
  const bytes = new Uint8Array(9);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 2, true);
  view.setUint32(4, 1, true);
  bytes[8] = index;
  return bytes;
}

try {
  assert.ok(existsSync(modulePath), `Missing ${modulePath}`);
  assert.ok(existsSync(wasmPath), `Missing ${wasmPath}`);

  announce("importing generated module");
  const { default: createOcgcore } = await import(pathToFileURL(modulePath).href);

  announce("instantiating WebAssembly module");
  module = await createOcgcore({
    locateFile(file) {
      return resolve(distRoot, file);
    },
    onAbort(reason) {
      console.error(`[ocgcore smoke] runtime aborted during ${stage}: ${String(reason)}`);
    },
  });

  announce("binding bridge exports");
  const versionMajor = module.cwrap("dln_ocg_version_major", "number", []);
  const versionMinor = module.cwrap("dln_ocg_version_minor", "number", []);
  const setCardData = module.cwrap("dln_ocg_set_card_data", "number", Array(12).fill("number"));
  const setCardSetcodes = module.cwrap("dln_ocg_set_card_setcodes", "number", Array(3).fill("number"));
  clearCardData = module.cwrap("dln_ocg_clear_card_data", null, []);
  const setScript = module.cwrap("dln_ocg_set_script", "number", Array(3).fill("number"));
  clearScripts = module.cwrap("dln_ocg_clear_scripts", null, []);
  const loadScript = module.cwrap("dln_ocg_load_script", "number", Array(2).fill("number"));
  clearLog = module.cwrap("dln_ocg_clear_log", null, []);
  getLog = module.cwrap("dln_ocg_get_log", "number", ["number"]);
  const create = module.cwrap("dln_ocg_create", "number", Array(7).fill("number"));
  destroy = module.cwrap("dln_ocg_destroy", "number", ["number"]);
  const newCard = module.cwrap("dln_ocg_new_card", "number", Array(8).fill("number"));
  const start = module.cwrap("dln_ocg_start", "number", ["number"]);
  const processDuel = module.cwrap("dln_ocg_process", "number", ["number"]);
  const getMessage = module.cwrap("dln_ocg_get_message", "number", ["number", "number"]);
  const setResponse = module.cwrap("dln_ocg_set_response", "number", ["number", "number", "number"]);
  const queryCount = module.cwrap("dln_ocg_query_count", "number", ["number", "number", "number"]);
  const queryCard = module.cwrap("dln_ocg_query_card", "number", Array(7).fill("number"));
  const queryField = module.cwrap("dln_ocg_query_field", "number", ["number", "number"]);

  const readBuffer = (reader, ...arguments_) => {
    const lengthPointer = module._malloc(4);
    try {
      module.HEAPU32[lengthPointer >>> 2] = 0;
      const pointer = reader(...arguments_, lengthPointer);
      const length = module.HEAPU32[lengthPointer >>> 2];
      if (pointer <= 0 || length <= 0) return new Uint8Array();
      return module.HEAPU8.slice(pointer, pointer + length);
    } finally {
      module._free(lengthPointer);
    }
  };

  const writeResponse = (bytes) => {
    const pointer = module._malloc(bytes.byteLength);
    try {
      module.HEAPU8.set(bytes, pointer);
      assert.equal(setResponse(handle, pointer, bytes.byteLength), 1, "OCG_DuelSetResponse failed");
    } finally {
      module._free(pointer);
    }
  };

  const withBytes = (bytes, action) => {
    const pointer = module._malloc(Math.max(1, bytes.byteLength));
    try {
      if (bytes.byteLength > 0) module.HEAPU8.set(bytes, pointer);
      return action(pointer);
    } finally {
      module._free(pointer);
    }
  };

  const encoder = new TextEncoder();
  const withName = (name, action) => withBytes(encoder.encode(`${name}\0`), action);

  const processUntilPause = () => {
    const packets = [];
    let status = 2;
    for (let iteration = 0; iteration < 32; iteration += 1) {
      status = processDuel(handle);
      assert.ok([0, 1, 2].includes(status), `Unexpected duel status ${status}`);
      packets.push(...parsePackets(readBuffer(getMessage, handle)));
      if (status !== 2) return { status, packets };
    }
    throw new Error("ocgcore did not pause within 32 process calls");
  };

  announce("reading ocgcore API version");
  assert.equal(versionMajor(), 11, "Unexpected ocgcore API major version");
  assert.equal(versionMinor(), 0, "Unexpected ocgcore API minor version");

  announce("registering pinned Mitsurugi card data and scripts");
  clearCardData();
  clearScripts();
  clearLog();
  for (const card of bundle.cards) {
    const race = BigInt(card.race);
    assert.equal(setCardData(
      card.code,
      card.alias,
      card.type,
      card.level,
      card.attribute,
      Number(race & 0xffff_ffffn),
      Number((race >> 32n) & 0xffff_ffffn),
      card.attack,
      card.defense,
      card.leftScale,
      card.rightScale,
      card.linkMarker,
    ), 1, `Could not register ${card.name}`);
    const setcodes = new Uint16Array(card.setcodes);
    assert.equal(
      withBytes(new Uint8Array(setcodes.buffer), (pointer) => setCardSetcodes(card.code, pointer, setcodes.length)),
      1,
      `Could not register ${card.name} setcodes`,
    );
  }
  for (const script of bundle.scripts) {
    const source = encoder.encode(script.source);
    assert.equal(
      withName(script.name, (namePointer) =>
        withBytes(source, (sourcePointer) => setScript(namePointer, sourcePointer, source.byteLength))),
      1,
      `Could not register ${script.name}`,
    );
  }

  announce("allocating duel");
  handle = create(0x12345678, 0x9abcdef0, 0, 0, 8000, 2, 1);
  assert.ok(handle > 0, "OCG_CreateDuel did not return a duel handle");

  announce("loading Project Ignis base scripts");
  for (const scriptName of bundle.baseScripts) {
    assert.equal(withName(scriptName, (pointer) => loadScript(handle, pointer)), 1, `Could not load ${scriptName}`);
  }

  announce("loading deterministic decks");
  for (const controller of [0, 1]) {
    for (const code of [SAJI_CODE, PRAYERS_CODE, CARD_CODE]) {
      assert.equal(newCard(handle, controller, 0, code, controller, LOCATION_DECK, 0, POS_FACEDOWN_DEFENSE), 1);
    }
  }

  announce("starting duel");
  assert.equal(start(handle), 1, "OCG_StartDuel failed");

  announce("processing until the first legal-action prompt");
  const startupPackets = [];
  let startupStatus = 2;
  let idlePacket = null;
  for (let windowIndex = 0; windowIndex < 16 && !idlePacket; windowIndex += 1) {
    const result = processUntilPause();
    startupStatus = result.status;
    startupPackets.push(...result.packets);
    idlePacket = result.packets.findLast((packet) => packet.type === MSG_SELECT_IDLECMD) ?? null;
    if (idlePacket) break;
    const chainPrompt = result.packets.findLast((packet) => packet.type === MSG_SELECT_CHAIN);
    assert.ok(chainPrompt, `Expected an early Chain window or idle command; received ${result.packets.map((packet) => packet.type).join(", ")}`);
    writeResponse(uint32Bytes(0xffffffff));
  }
  const messageTypes = startupPackets.map((packet) => packet.type);
  assert.ok(messageTypes.includes(MSG_NEW_TURN), `Missing MSG_NEW_TURN; received ${messageTypes.join(", ")}`);
  assert.equal(startupStatus, 1, `Expected ocgcore to await a response, received status ${startupStatus}`);
  assert.ok(idlePacket, `Missing MSG_SELECT_IDLECMD; received ${messageTypes.join(", ")}`);

  announce("decoding normal-summon action");
  const idleView = new DataView(idlePacket.payload.buffer, idlePacket.payload.byteOffset, idlePacket.payload.byteLength);
  assert.equal(idlePacket.payload[1], 0, "Expected player 0 to receive the idle prompt");
  assert.equal(idleView.getUint32(2, true), 1, "Expected exactly one normal-summon action");
  assert.equal(idleView.getUint32(6, true), CARD_CODE);
  assert.equal(idlePacket.payload[10], 0);
  assert.equal(idlePacket.payload[11], LOCATION_HAND);
  assert.equal(idleView.getUint32(12, true), 0);

  announce("submitting normal-summon action");
  writeResponse(uint32Bytes(0));

  const choiceTrace = [];
  let pendingPrompt = null;
  for (let choiceIndex = 0; choiceIndex < 4 && queryCount(handle, 0, LOCATION_MZONE) === 0; choiceIndex += 1) {
    const result = processUntilPause();
    choiceTrace.push(...result.packets.map((packet) => packet.type));
    if (queryCount(handle, 0, LOCATION_MZONE) > 0) {
      pendingPrompt = result.packets.findLast((packet) =>
        [MSG_SELECT_EFFECTYN, MSG_SELECT_YESNO, MSG_SELECT_OPTION, MSG_SELECT_CARD, MSG_SELECT_CHAIN, MSG_SELECT_IDLECMD].includes(packet.type)) ?? null;
      break;
    }

    const prompt = result.packets.findLast((packet) => packet.type === MSG_SELECT_PLACE || packet.type === MSG_SELECT_POSITION);
    assert.ok(prompt, `Expected a place or position prompt; received ${result.packets.map((packet) => packet.type).join(", ")}`);

    if (prompt.type === MSG_SELECT_PLACE) {
      announce("resolving monster-zone choice");
      assert.equal(prompt.payload[1], 0, "Expected player 0 place prompt");
      assert.equal(prompt.payload[2], 1, "Expected one place selection");
      const unavailable = new DataView(prompt.payload.buffer, prompt.payload.byteOffset, prompt.payload.byteLength).getUint32(3, true);
      assert.equal(unavailable & 1, 0, "M1 should be legal on an empty board");
      writeResponse(Uint8Array.from([0, LOCATION_MZONE, 0]));
      continue;
    }

    announce("resolving battle-position choice");
    const allowed = prompt.payload[6];
    const selectedPosition = (allowed & 0x01) !== 0 ? 0x01 : allowed & -allowed;
    assert.ok(selectedPosition > 0, `No legal position in mask ${allowed}`);
    writeResponse(uint32Bytes(selectedPosition));
  }

  announce("verifying the selected card moved");
  assert.equal(queryCount(handle, 0, LOCATION_HAND), 1, "Player 0 should still hold Mitsurugi Prayers after the summon");
  assert.equal(queryCount(handle, 0, LOCATION_MZONE), 1, "Player 0 should have one monster on the field");
  const monsterQuery = readBuffer(queryCard, handle, QUERY_CODE, 0, LOCATION_MZONE, 0, 0);
  assert.equal(readQueryUint32(monsterQuery, QUERY_CODE), CARD_CODE, "M1 query returned the wrong card code");
  const fieldQuery = readBuffer(queryField, handle);
  assert.ok(fieldQuery.byteLength > 0, "Field query returned no data");

  announce("activating and resolving Aramasa's search effect");
  let activatedAramasa = false;
  let selectedSearchTarget = false;
  const effectTrace = [];
  for (let choiceIndex = 0; choiceIndex < 24 && queryCount(handle, 0, LOCATION_HAND) < 2; choiceIndex += 1) {
    if (!pendingPrompt) {
      const result = processUntilPause();
      effectTrace.push(...result.packets.map((packet) => packet.type));
      pendingPrompt = result.packets.findLast((packet) =>
        [MSG_SELECT_EFFECTYN, MSG_SELECT_YESNO, MSG_SELECT_OPTION, MSG_SELECT_CARD, MSG_SELECT_CHAIN, MSG_SELECT_IDLECMD].includes(packet.type)) ?? null;
    }
    assert.ok(pendingPrompt, "Expected an effect or Chain prompt while resolving Aramasa");

    if (pendingPrompt.type === MSG_SELECT_CHAIN) {
      const player = pendingPrompt.payload[1];
      const count = new DataView(
        pendingPrompt.payload.buffer,
        pendingPrompt.payload.byteOffset,
        pendingPrompt.payload.byteLength,
      ).getUint32(12, true);
      if (player === 0 && count > 0 && !activatedAramasa) {
        writeResponse(uint32Bytes(0));
        activatedAramasa = true;
      } else {
        writeResponse(uint32Bytes(0xffffffff));
      }
    } else if (pendingPrompt.type === MSG_SELECT_EFFECTYN) {
      writeResponse(uint32Bytes(1));
      activatedAramasa = true;
    } else if (pendingPrompt.type === MSG_SELECT_YESNO) {
      writeResponse(uint32Bytes(0));
    } else if (pendingPrompt.type === MSG_SELECT_OPTION) {
      writeResponse(uint32Bytes(0));
    } else if (pendingPrompt.type === MSG_SELECT_CARD) {
      writeResponse(selectedCardBytes(0));
      selectedSearchTarget = true;
    } else {
      throw new Error(`Reached idle command before Aramasa resolved; trace: ${effectTrace.join(", ")}`);
    }
    pendingPrompt = null;
  }

  assert.equal(activatedAramasa, true, "Aramasa's trigger was not activated");
  assert.equal(selectedSearchTarget, true, "Aramasa's search target was not selected");
  assert.equal(queryCount(handle, 0, LOCATION_HAND), 2, "Aramasa should add Saji to Player 0's hand");
  const handCodes = Array.from({ length: queryCount(handle, 0, LOCATION_HAND) }, (_, sequence) => {
    const query = readBuffer(queryCard, handle, QUERY_CODE, 0, LOCATION_HAND, sequence, 0);
    return readQueryUint32(query, QUERY_CODE);
  });
  assert.ok(handCodes.includes(SAJI_CODE), `Expected Saji in hand; found ${handCodes.join(", ")}`);

  announce("advancing through a real phase transition");
  for (let windowIndex = 0; windowIndex < 16 && pendingPrompt?.type !== MSG_SELECT_IDLECMD; windowIndex += 1) {
    if (pendingPrompt?.type === MSG_SELECT_CHAIN) {
      writeResponse(uint32Bytes(0xffffffff));
      pendingPrompt = null;
    }
    const result = processUntilPause();
    effectTrace.push(...result.packets.map((packet) => packet.type));
    pendingPrompt = result.packets.findLast((packet) =>
      packet.type === MSG_SELECT_CHAIN || packet.type === MSG_SELECT_IDLECMD) ?? null;
    assert.ok(pendingPrompt, `Expected a Chain window or idle command after Aramasa resolved; received ${result.packets.map((packet) => packet.type).join(", ")}`);
  }
  assert.equal(pendingPrompt?.type, MSG_SELECT_IDLECMD, "Expected the Main Phase idle command after the Chain resolved");
  writeResponse(uint32Bytes(7));
  pendingPrompt = null;
  let sawPhaseTransition = false;
  for (let choiceIndex = 0; choiceIndex < 8 && !sawPhaseTransition; choiceIndex += 1) {
    const result = processUntilPause();
    effectTrace.push(...result.packets.map((packet) => packet.type));
    sawPhaseTransition = result.packets.some((packet) => packet.type === MSG_NEW_PHASE || packet.type === MSG_NEW_TURN);
    const chainPrompt = result.packets.findLast((packet) => packet.type === MSG_SELECT_CHAIN);
    if (!sawPhaseTransition && chainPrompt) writeResponse(uint32Bytes(0xffffffff));
  }
  assert.equal(sawPhaseTransition, true, "End-turn response did not produce a phase or turn transition");

  console.log(JSON.stringify({
    apiVersion: `${versionMajor()}.${versionMinor()}`,
    startupMessageTypes: messageTypes,
    choiceMessageTypes: choiceTrace,
    effectMessageTypes: effectTrace,
    bundle: bundle.id,
    resolvedAction: `Normal Summon ${CARD_NAME}, resolve its search, and advance phase`,
    field: {
      player0HandCount: queryCount(handle, 0, LOCATION_HAND),
      player0HandCodes: handCodes,
      player0MonsterCount: queryCount(handle, 0, LOCATION_MZONE),
      queriedCardCode: readQueryUint32(monsterQuery, QUERY_CODE),
      fieldQueryBytes: fieldQuery.byteLength,
    },
  }, null, 2));

  announce("destroying duel");
  assert.equal(destroy(handle), 1, "OCG_DestroyDuel failed");
  handle = 0;
  clearCardData();
  clearScripts();
  clearLog();
  announce("passed");
} catch (error) {
  console.error(`[ocgcore smoke] FAILED during ${stage}`);
  console.error(conciseError(error));
  if (module && getLog) {
    const lengthPointer = module._malloc(4);
    try {
      module.HEAPU32[lengthPointer >>> 2] = 0;
      const pointer = getLog(lengthPointer);
      const length = module.HEAPU32[lengthPointer >>> 2];
      if (pointer > 0 && length > 0) {
        console.error(`[ocgcore smoke] core diagnostic:\n${new TextDecoder().decode(module.HEAPU8.slice(pointer, pointer + length))}`);
      }
    } finally {
      module._free(lengthPointer);
    }
  }
  process.exitCode = 1;
} finally {
  if (handle > 0 && destroy) {
    try {
      destroy(handle);
    } catch {
      // Preserve the original failure; teardown is best-effort in the smoke harness.
    }
  }
  if (clearCardData) {
    try {
      clearCardData();
    } catch {
      // Preserve the original failure.
    }
  }
  if (clearScripts) {
    try {
      clearScripts();
    } catch {
      // Preserve the original failure.
    }
  }
  if (clearLog) {
    try {
      clearLog();
    } catch {
      // Preserve the original failure.
    }
  }
}
