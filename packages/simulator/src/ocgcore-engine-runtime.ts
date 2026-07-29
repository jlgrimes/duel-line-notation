import {
  INITIAL_ENGINE_SNAPSHOT,
  type AuthoritativeCard,
  type AuthoritativeChainLink,
  type AuthoritativeDuelState,
  type AuthoritativePlayerState,
  type EngineCommand,
  type EngineEvent,
  type EngineSnapshot,
  type EngineWorkerRequest,
  type EngineWorkerResponse,
} from "./engine-protocol.js";
import {
  loadMitsurugiCardBundle,
  type MitsurugiCardBundle,
  type OcgcoreCardRecord,
} from "./mitsurugi-card-bundle.js";
import {
  decodeOcgcorePrompt,
  OCGCORE_MESSAGE_NAMES,
  parseOcgcorePackets,
  phaseName,
  type DecodedOcgcorePrompt,
  type OcgcorePacket,
} from "./ocgcore-protocol.js";
import type { PlaybackFrame, VisualFieldSlot } from "@dln/notation";

interface OcgcoreModule {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  _malloc(size: number): number;
  _free(pointer: number): void;
  cwrap(
    name: string,
    returnType: "number" | null,
    argumentTypes: Array<"number">,
  ): (...arguments_: number[]) => number;
  _dln_ocg_set_card_setcodes?: unknown;
  _dln_ocg_set_script?: unknown;
  _dln_ocg_clear_scripts?: unknown;
  _dln_ocg_load_script?: unknown;
  _dln_ocg_clear_log?: unknown;
  _dln_ocg_get_log?: unknown;
}

interface OcgcoreFactoryOptions {
  locateFile(file: string): string;
  onAbort?(reason: unknown): void;
}

type OcgcoreFactory = (options: OcgcoreFactoryOptions) => Promise<OcgcoreModule>;

interface OcgcoreBindings {
  versionMajor(): number;
  versionMinor(): number;
  setCardData(
    code: number,
    alias: number,
    type: number,
    level: number,
    attribute: number,
    raceLow: number,
    raceHigh: number,
    attack: number,
    defense: number,
    leftScale: number,
    rightScale: number,
    linkMarker: number,
  ): number;
  clearCardData(): void;
  create(
    seedLow: number,
    seedHigh: number,
    flagsLow: number,
    flagsHigh: number,
    startingLifePoints: number,
    startingDrawCount: number,
    drawCountPerTurn: number,
  ): number;
  destroy(handle: number): number;
  newCard(
    handle: number,
    team: number,
    duelist: number,
    code: number,
    controller: number,
    location: number,
    sequence: number,
    position: number,
  ): number;
  start(handle: number): number;
  process(handle: number): number;
  getMessage(handle: number, lengthPointer: number): number;
  setResponse(handle: number, responsePointer: number, length: number): number;
  queryCount(handle: number, team: number, location: number): number;
  queryCard(
    handle: number,
    flags: number,
    controller: number,
    location: number,
    sequence: number,
    overlaySequence: number,
    lengthPointer: number,
  ): number;
  queryField(handle: number, lengthPointer: number): number;
}

interface OcgcoreScriptBindings {
  setCardSetcodes(code: number, setcodesPointer: number, count: number): number;
  setScript(namePointer: number, sourcePointer: number, sourceLength: number): number;
  clearScripts(): void;
  loadScript(handle: number, namePointer: number): number;
  clearLog(): void;
  getLog(lengthPointer: number): number;
}

type SupportedPrompt = DecodedOcgcorePrompt;

interface QueriedCard {
  code: number;
  type: number;
  level: number;
  rank: number;
  attack: number;
  defense: number;
  owner: number;
  isPublic: boolean;
  position: number;
  sequence: number;
}

export interface OcgcorePacketSummary {
  totalBytes: number;
  packetBytes: number;
  messageType: number;
  messageName: string;
}

const CARD_CODE = 15025844;
const CARD_NAME = "Mystical Elf";
const CARD_ALIAS = "ELF";
const MITSURUGI_ALIAS = "ARAMASA";
const MITSURUGI_PRAYERS = 45171524;
const MITSURUGI_SAJI = 18176525;

const LOCATION_DECK = 0x01;
const LOCATION_HAND = 0x02;
const LOCATION_MZONE = 0x04;
const POS_FACEUP = 0x05;
const POS_FACEDOWN_DEFENSE = 0x08;
const QUERY_CODE = 0x01;
const QUERY_POSITION = 0x02;
const QUERY_TYPE = 0x08;
const QUERY_LEVEL = 0x10;
const QUERY_RANK = 0x20;
const QUERY_ATTACK = 0x100;
const QUERY_DEFENSE = 0x200;
const QUERY_OWNER = 0x40000;
const QUERY_IS_PUBLIC = 0x100000;
const QUERY_CARD_STATE = QUERY_CODE | QUERY_POSITION | QUERY_TYPE | QUERY_LEVEL
  | QUERY_RANK | QUERY_ATTACK | QUERY_DEFENSE | QUERY_OWNER | QUERY_IS_PUBLIC;

const MSG_NEW_TURN = 40;

function copySnapshot(snapshot: EngineSnapshot): EngineSnapshot {
  return structuredClone(snapshot);
}

function numberArguments(count: number): Array<"number"> {
  return Array.from({ length: count }, () => "number" as const);
}

export function summarizeFirstOcgcorePacket(bytes: Uint8Array): OcgcorePacketSummary {
  const first = parseOcgcorePackets(bytes)[0];
  if (!first) throw new Error("ocgcore produced an empty message buffer.");
  return {
    totalBytes: bytes.byteLength,
    packetBytes: first.packetBytes,
    messageType: first.type,
    messageName: OCGCORE_MESSAGE_NAMES[first.type] ?? `MSG_${first.type}`,
  };
}

function queryUint32(bytes: Uint8Array, wantedFlag: number): number {
  return queryScalar(bytes, wantedFlag, 4);
}

function queryScalar(bytes: Uint8Array, wantedFlag: number, size: 1 | 4, signed = false): number {
  let offset = 0;
  while (offset + 6 <= bytes.byteLength) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.byteLength - offset);
    const segmentLength = view.getUint16(0, true);
    const segmentEnd = offset + 2 + segmentLength;
    if (segmentLength < 4 || segmentEnd > bytes.byteLength) {
      throw new Error(`Malformed ocgcore query segment at byte ${offset}.`);
    }
    const flag = view.getUint32(2, true);
    if (flag === wantedFlag) {
      if (segmentLength < 4 + size) throw new Error(`Query flag ${wantedFlag} has no ${size}-byte payload.`);
      if (size === 1) return view.getUint8(6);
      return signed ? view.getInt32(6, true) : view.getUint32(6, true);
    }
    if (flag === 0x80000000) break;
    offset = segmentEnd;
  }
  throw new Error(`ocgcore query did not include flag ${wantedFlag}.`);
}

function bindModule(module: OcgcoreModule): OcgcoreBindings {
  return {
    versionMajor: module.cwrap("dln_ocg_version_major", "number", []) as OcgcoreBindings["versionMajor"],
    versionMinor: module.cwrap("dln_ocg_version_minor", "number", []) as OcgcoreBindings["versionMinor"],
    setCardData: module.cwrap("dln_ocg_set_card_data", "number", numberArguments(12)) as OcgcoreBindings["setCardData"],
    clearCardData: module.cwrap("dln_ocg_clear_card_data", null, []) as OcgcoreBindings["clearCardData"],
    create: module.cwrap("dln_ocg_create", "number", numberArguments(7)) as OcgcoreBindings["create"],
    destroy: module.cwrap("dln_ocg_destroy", "number", ["number"]) as OcgcoreBindings["destroy"],
    newCard: module.cwrap("dln_ocg_new_card", "number", numberArguments(8)) as OcgcoreBindings["newCard"],
    start: module.cwrap("dln_ocg_start", "number", ["number"]) as OcgcoreBindings["start"],
    process: module.cwrap("dln_ocg_process", "number", ["number"]) as OcgcoreBindings["process"],
    getMessage: module.cwrap("dln_ocg_get_message", "number", ["number", "number"]) as OcgcoreBindings["getMessage"],
    setResponse: module.cwrap("dln_ocg_set_response", "number", ["number", "number", "number"]) as OcgcoreBindings["setResponse"],
    queryCount: module.cwrap("dln_ocg_query_count", "number", ["number", "number", "number"]) as OcgcoreBindings["queryCount"],
    queryCard: module.cwrap("dln_ocg_query_card", "number", numberArguments(7)) as OcgcoreBindings["queryCard"],
    queryField: module.cwrap("dln_ocg_query_field", "number", ["number", "number"]) as OcgcoreBindings["queryField"],
  };
}

function bindScriptModule(module: OcgcoreModule): OcgcoreScriptBindings | null {
  if (
    typeof module._dln_ocg_set_card_setcodes !== "function"
    || typeof module._dln_ocg_set_script !== "function"
    || typeof module._dln_ocg_clear_scripts !== "function"
    || typeof module._dln_ocg_load_script !== "function"
    || typeof module._dln_ocg_clear_log !== "function"
    || typeof module._dln_ocg_get_log !== "function"
  ) {
    return null;
  }
  return {
    setCardSetcodes: module.cwrap("dln_ocg_set_card_setcodes", "number", numberArguments(3)) as OcgcoreScriptBindings["setCardSetcodes"],
    setScript: module.cwrap("dln_ocg_set_script", "number", numberArguments(3)) as OcgcoreScriptBindings["setScript"],
    clearScripts: module.cwrap("dln_ocg_clear_scripts", null, []) as OcgcoreScriptBindings["clearScripts"],
    loadScript: module.cwrap("dln_ocg_load_script", "number", numberArguments(2)) as OcgcoreScriptBindings["loadScript"],
    clearLog: module.cwrap("dln_ocg_clear_log", null, []) as OcgcoreScriptBindings["clearLog"],
    getLog: module.cwrap("dln_ocg_get_log", "number", ["number"]) as OcgcoreScriptBindings["getLog"],
  };
}

export class OcgcoreEngineRuntime {
  private currentSnapshot = copySnapshot(INITIAL_ENGINE_SNAPSHOT);
  private module: OcgcoreModule | null = null;
  private bindings: OcgcoreBindings | null = null;
  private scriptBindings: OcgcoreScriptBindings | null = null;
  private duelHandle = 0;
  private pendingPrompt: SupportedPrompt | null = null;
  private activeCardCode = CARD_CODE;
  private activeCardName = CARD_NAME;
  private activeCardAlias = CARD_ALIAS;
  private readonly cardRecords = new Map<number, OcgcoreCardRecord>();
  private currentDuelPhase = 0;
  private currentTurnPlayer = 0;
  private currentTurnCount = 0;

  snapshot(): EngineSnapshot {
    return copySnapshot(this.currentSnapshot);
  }

  async handle(request: EngineWorkerRequest): Promise<EngineWorkerResponse> {
    const events: EngineEvent[] = [];
    try {
      await this.execute(request.command, events);
      return { requestId: request.requestId, ok: true, snapshot: this.snapshot(), events };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const coreDiagnostic = this.readAndClearCoreLog();
      if (coreDiagnostic) {
        events.push({ type: "log", level: "error", message: "ocgcore diagnostic", detail: coreDiagnostic });
      }
      this.currentSnapshot = { ...this.currentSnapshot, phase: "error", statusMessage: message, prompt: null };
      events.push(
        { type: "log", level: "error", message: "ocgcore worker failed", detail: message },
        { type: "status", phase: "error", message },
      );
      return { requestId: request.requestId, ok: false, snapshot: this.snapshot(), events, error: message };
    }
  }

  private async execute(command: EngineCommand, events: EngineEvent[]): Promise<void> {
    if (command.type === "initialize") return this.initialize(events);
    if (command.type === "perform-action") return this.performAction(command.promptId, command.optionId, events);
    if (command.type === "process-step") {
      const firstOption = this.pendingPrompt?.prompt.options[0];
      if (!this.pendingPrompt || !firstOption) {
        throw new Error("ocgcore is waiting, but no supported choice is available.");
      }
      return this.performAction(this.pendingPrompt.prompt.id, firstOption.id, events);
    }
    this.reset(events);
  }

  private async initialize(events: EngineEvent[]): Promise<void> {
    this.destroyDuel();
    this.module = null;
    this.bindings = null;
    this.scriptBindings = null;
    this.pendingPrompt = null;
    this.activeCardCode = CARD_CODE;
    this.activeCardName = CARD_NAME;
    this.activeCardAlias = CARD_ALIAS;
    this.cardRecords.clear();
    this.currentDuelPhase = 0;
    this.currentTurnPlayer = 0;
    this.currentTurnCount = 0;
    this.currentSnapshot = {
      phase: "starting",
      statusMessage: "Loading real ocgcore…",
      engineVersion: null,
      stepValue: 0,
      board: null,
      duel: null,
      prompt: null,
    };
    events.push(
      { type: "status", phase: "starting", message: this.currentSnapshot.statusMessage },
      { type: "log", level: "info", message: "Engine worker started", detail: "Loading the CI-built Project Ignis core from the same origin." },
    );

    const moduleUrl = new URL("/ocgcore/ocgcore.js", globalThis.location.origin).href;
    const wasmUrl = new URL("/ocgcore/ocgcore.wasm", globalThis.location.origin).href;
    const imported = await import(/* @vite-ignore */ moduleUrl) as { default?: OcgcoreFactory };
    if (typeof imported.default !== "function") {
      throw new Error("The published ocgcore module does not expose its Emscripten factory.");
    }

    let abortReason: unknown = null;
    const loadedModule = await imported.default({
      locateFile(file) {
        return file.endsWith(".wasm") ? wasmUrl : new URL(`/ocgcore/${file}`, globalThis.location.origin).href;
      },
      onAbort(reason) {
        abortReason = reason;
      },
    });
    if (abortReason !== null) throw new Error(`ocgcore aborted while loading: ${String(abortReason)}`);

    this.module = loadedModule;
    const bindings = bindModule(loadedModule);
    this.bindings = bindings;
    this.scriptBindings = bindScriptModule(loadedModule);
    const major = bindings.versionMajor();
    const minor = bindings.versionMinor();
    if (major !== 11 || minor !== 0) {
      throw new Error(`Unsupported ocgcore API ${major}.${minor}; expected 11.0.`);
    }
    events.push({ type: "log", level: "success", message: "Real ocgcore WASM loaded", detail: `Project Ignis API ${major}.${minor}.` });

    let mitsurugiBundle: MitsurugiCardBundle | null = null;
    if (this.scriptBindings) {
      const loadedBundle = await loadMitsurugiCardBundle();
      mitsurugiBundle = loadedBundle;
      this.registerMitsurugiBundle(loadedBundle);
      const bootstrapCard = loadedBundle.cards.find((card) => card.code === loadedBundle.bootstrapCardCode);
      if (!bootstrapCard) throw new Error("The Mitsurugi bootstrap card is missing.");
      this.activeCardCode = bootstrapCard.code;
      this.activeCardName = bootstrapCard.name;
      this.activeCardAlias = MITSURUGI_ALIAS;
      for (const card of loadedBundle.cards) this.cardRecords.set(card.code, card);
      events.push({
        type: "log",
        level: "success",
        message: "Mitsurugi data registered",
        detail: `${loadedBundle.cards.length} cards and ${loadedBundle.scripts.length} Lua scripts from pinned Project Ignis revisions.`,
      });
    } else {
      bindings.clearCardData();
      if (bindings.setCardData(CARD_CODE, 0, 0x11, 4, 0x10, 0x02, 0, 800, 2000, 0, 0, 0) !== 1) {
        throw new Error(`Could not register ${CARD_NAME} with the engine card reader.`);
      }
      events.push({
        type: "log",
        level: "info",
        message: "Legacy ocgcore asset detected",
        detail: "Using the scriptless Mystical Elf bootstrap until the refreshed WASM bridge is published.",
      });
    }

    const startingDrawCount = mitsurugiBundle ? 2 : 1;
    this.duelHandle = bindings.create(0x12345678, 0x9abcdef0, 0, 0, 8000, startingDrawCount, 1);
    if (this.duelHandle <= 0) throw new Error("ocgcore could not allocate a duel.");
    events.push({ type: "log", level: "success", message: "Duel allocated", detail: `Engine handle ${this.duelHandle}.` });

    if (mitsurugiBundle) {
      for (const scriptName of mitsurugiBundle.baseScripts) {
        if (this.loadRegisteredScript(scriptName) !== 1) {
          throw new Error(`ocgcore could not load the base script ${scriptName}.`);
        }
      }
    }

    const player0Deck = mitsurugiBundle
      ? [MITSURUGI_SAJI, MITSURUGI_PRAYERS, this.activeCardCode]
      : [this.activeCardCode];
    const player1Deck = mitsurugiBundle
      ? [MITSURUGI_SAJI, MITSURUGI_PRAYERS, this.activeCardCode]
      : [this.activeCardCode];
    for (const [controller, deck] of [player0Deck, player1Deck].entries()) {
      for (const code of deck) {
        if (bindings.newCard(this.duelHandle, controller, 0, code, controller, LOCATION_DECK, 0, POS_FACEDOWN_DEFENSE) !== 1) {
          throw new Error(`ocgcore could not load Player ${controller + 1}'s deterministic deck.`);
        }
      }
    }
    if (bindings.start(this.duelHandle) !== 1) throw new Error("ocgcore rejected the duel start request.");

    const processed = this.processUntilPause();
    if (!processed.packets.some((packet) => packet.type === MSG_NEW_TURN)) {
      throw new Error("ocgcore did not emit MSG_NEW_TURN during startup.");
    }
    this.pendingPrompt = this.findSupportedPrompt(processed.packets);
    if (!this.pendingPrompt) {
      throw new Error("ocgcore reached a prompt, but no supported choice was decoded.");
    }

    const duel = this.buildDuelState();
    const board = this.buildBoard(false, duel);
    const engineVersion = major + minor / 100;
    this.currentSnapshot = {
      phase: "ready",
      statusMessage: this.pendingPrompt.prompt.title,
      engineVersion,
      stepValue: processed.status,
      board,
      duel,
      prompt: this.pendingPrompt.prompt,
    };
    events.push(
      { type: "log", level: "success", message: "Real opening hand queried", detail: `${this.activeCardName} is in player 0's hand according to ocgcore.` },
      { type: "log", level: "success", message: "Engine choice decoded", detail: this.pendingPrompt.prompt.title },
      { type: "initialized", engineVersion },
      { type: "board-updated", frameKey: board.key },
      { type: "status", phase: "ready", message: this.currentSnapshot.statusMessage },
    );
  }

  private registerMitsurugiBundle(bundle: MitsurugiCardBundle): void {
    if (!this.bindings || !this.scriptBindings) {
      throw new Error("The ocgcore script bridge is unavailable.");
    }
    this.bindings.clearCardData();
    this.scriptBindings.clearScripts();
    this.scriptBindings.clearLog();
    for (const card of bundle.cards) this.registerCard(card);
    for (const script of bundle.scripts) this.registerScript(script.name, script.source);
  }

  private registerCard(card: OcgcoreCardRecord): void {
    if (!this.bindings || !this.scriptBindings) {
      throw new Error("The ocgcore script bridge is unavailable.");
    }
    const race = BigInt(card.race);
    const raceLow = Number(race & 0xffff_ffffn);
    const raceHigh = Number((race >> 32n) & 0xffff_ffffn);
    if (this.bindings.setCardData(
      card.code,
      card.alias,
      card.type,
      card.level,
      card.attribute,
      raceLow,
      raceHigh,
      card.attack,
      card.defense,
      card.leftScale,
      card.rightScale,
      card.linkMarker,
    ) !== 1) {
      throw new Error(`Could not register ${card.name} card data.`);
    }

    const packedSetcodes = new Uint16Array(card.setcodes);
    const bytes = new Uint8Array(packedSetcodes.buffer);
    const result = this.withAllocatedBytes(bytes, (pointer) =>
      this.scriptBindings!.setCardSetcodes(card.code, pointer, packedSetcodes.length));
    if (result !== 1) throw new Error(`Could not register ${card.name} setcodes.`);
  }

  private registerScript(name: string, source: string): void {
    if (!this.scriptBindings) throw new Error("The ocgcore script bridge is unavailable.");
    const encoder = new TextEncoder();
    const nameBytes = encoder.encode(`${name}\0`);
    const sourceBytes = encoder.encode(source);
    const result = this.withAllocatedBytes(nameBytes, (namePointer) =>
      this.withAllocatedBytes(sourceBytes, (sourcePointer) =>
        this.scriptBindings!.setScript(namePointer, sourcePointer, sourceBytes.byteLength)));
    if (result !== 1) throw new Error(`Could not register Lua script ${name}.`);
  }

  private loadRegisteredScript(name: string): number {
    if (!this.scriptBindings || this.duelHandle <= 0) return 0;
    const nameBytes = new TextEncoder().encode(`${name}\0`);
    return this.withAllocatedBytes(nameBytes, (pointer) =>
      this.scriptBindings!.loadScript(this.duelHandle, pointer));
  }

  private withAllocatedBytes<T>(bytes: Uint8Array, operation: (pointer: number) => T): T {
    if (!this.module) throw new Error("The ocgcore module is not loaded.");
    const pointer = this.module._malloc(Math.max(1, bytes.byteLength));
    try {
      if (bytes.byteLength > 0) this.module.HEAPU8.set(bytes, pointer);
      return operation(pointer);
    } finally {
      this.module._free(pointer);
    }
  }

  private readAndClearCoreLog(): string | null {
    if (!this.scriptBindings) return null;
    const bytes = this.readBuffer(this.scriptBindings.getLog, []);
    this.scriptBindings.clearLog();
    if (bytes.byteLength === 0) return null;
    return new TextDecoder().decode(bytes);
  }

  private performAction(promptId: string, optionId: string, events: EngineEvent[]): void {
    if (!this.bindings || this.duelHandle <= 0 || !this.pendingPrompt) {
      throw new Error("There is no supported ocgcore choice to resolve.");
    }
    if (this.pendingPrompt.prompt.id !== promptId) {
      throw new Error(`The prompt ${promptId} is no longer active.`);
    }
    const selected = this.pendingPrompt.choices.find((choice) => choice.optionId === optionId);
    const selectedOption = this.pendingPrompt.prompt.options.find((option) => option.id === optionId);
    if (!selected || !selectedOption) {
      throw new Error(`The choice ${optionId} is no longer legal.`);
    }

    const previous = this.currentSnapshot.stepValue;
    const hadFieldCard = this.hasFieldCard();
    const promptTitle = this.pendingPrompt.prompt.title;
    this.writeResponse(selected.response);
    this.pendingPrompt = null;

    const processed = this.processUntilPause();
    const nextPrompt = this.findSupportedPrompt(processed.packets);
    this.pendingPrompt = nextPrompt;
    const hasFieldCard = this.hasFieldCard();
    const duel = this.buildDuelState();
    const board = this.buildBoard(!hadFieldCard && hasFieldCard, duel);
    const statusMessage = nextPrompt?.prompt.title
      ?? (hasFieldCard ? `${this.activeCardName} was Normal Summoned by ocgcore` : "Engine choice resolved");

    this.currentSnapshot = {
      ...this.currentSnapshot,
      phase: "ready",
      statusMessage,
      stepValue: processed.status,
      board,
      duel,
      prompt: nextPrompt?.prompt ?? null,
    };
    const packetNames = processed.packets.map((packet) => OCGCORE_MESSAGE_NAMES[packet.type] ?? `MSG_${packet.type}`);
    events.push(
      { type: "step-result", previous, next: processed.status },
      { type: "log", level: "success", message: selectedOption.label, detail: `Resolved “${promptTitle}” through the real ocgcore response buffer.` },
      { type: "log", level: "success", message: "Core packets processed", detail: packetNames.join(" → ") || "No packets" },
      { type: "board-updated", frameKey: board.key },
      { type: "status", phase: "ready", message: statusMessage },
    );
  }

  private processUntilPause(): { status: number; packets: OcgcorePacket[] } {
    if (!this.bindings || this.duelHandle <= 0) {
      throw new Error("Initialize ocgcore before processing the duel.");
    }
    const packets: OcgcorePacket[] = [];
    let status = 2;
    for (let iteration = 0; iteration < 64; iteration += 1) {
      status = this.bindings.process(this.duelHandle);
      if (![0, 1, 2].includes(status)) throw new Error(`ocgcore returned unknown process status ${status}.`);
      const nextPackets = parseOcgcorePackets(this.readBuffer(this.bindings.getMessage, [this.duelHandle]));
      this.observePackets(nextPackets);
      packets.push(...nextPackets);
      if (status !== 2) return { status, packets };
    }
    throw new Error("ocgcore did not reach a stable prompt within 64 process calls.");
  }

  private findSupportedPrompt(packets: OcgcorePacket[]): SupportedPrompt | null {
    for (let index = packets.length - 1; index >= 0; index -= 1) {
      const packet = packets[index];
      if (!packet) continue;
      const prompt = decodeOcgcorePrompt(packet, {
        cardName: (code) => this.resolveCardName(code),
        effectText: (description) => this.resolveEffectText(description),
      });
      if (prompt) return prompt;
    }
    return null;
  }

  private observePackets(packets: OcgcorePacket[]): void {
    for (const packet of packets) {
      if (packet.type === MSG_NEW_TURN && packet.payload.byteLength >= 2) {
        this.currentTurnPlayer = packet.payload[1]!;
        this.currentTurnCount += 1;
      } else if (packet.type === 41 && packet.payload.byteLength >= 3) {
        this.currentDuelPhase = new DataView(
          packet.payload.buffer,
          packet.payload.byteOffset + 1,
          2,
        ).getUint16(0, true);
      }
    }
  }

  private resolveCardName(code: number): string {
    return this.cardRecords.get(code)?.name
      ?? (code === CARD_CODE ? CARD_NAME : `Card ${code}`);
  }

  private resolveEffectText(description: bigint): string {
    const code = Number(description >> 20n);
    const stringIndex = Number(description & 0xfffffn);
    const text = this.cardRecords.get(code)?.effectStrings[stringIndex];
    if (text) return text;
    if (description === 0n) return "Resolve this effect.";
    return `Effect description ${description.toString()}`;
  }

  private currentPhaseLabel(): string {
    return phaseName(this.currentDuelPhase);
  }

  private buildDuelState(): AuthoritativeDuelState {
    if (!this.bindings || this.duelHandle <= 0) {
      throw new Error("Cannot query duel state before duel allocation.");
    }
    const field = this.parseFieldQuery(this.readBuffer(this.bindings.queryField, [this.duelHandle]));
    return {
      turnCount: this.currentTurnCount,
      turnPlayer: this.currentTurnPlayer,
      phase: this.currentDuelPhase,
      phaseName: this.currentPhaseLabel(),
      players: [
        this.buildPlayerState(0, field.lifePoints[0]),
        this.buildPlayerState(1, field.lifePoints[1]),
      ],
      chain: field.chain,
    };
  }

  private buildPlayerState(controller: 0 | 1, lifePoints: number): AuthoritativePlayerState {
    if (!this.bindings || this.duelHandle <= 0) {
      throw new Error("Cannot query player state before duel allocation.");
    }
    return {
      lifePoints,
      deckCount: this.bindings.queryCount(this.duelHandle, controller, LOCATION_DECK),
      hand: this.queryList(controller, LOCATION_HAND),
      monsterZones: this.queryFixedZone(controller, LOCATION_MZONE, 7),
      spellTrapZones: this.queryFixedZone(controller, 0x08, 8),
      graveyard: this.queryList(controller, 0x10),
      banished: this.queryList(controller, 0x20),
      extraDeck: this.queryList(controller, 0x40),
    };
  }

  private queryList(controller: 0 | 1, location: number): AuthoritativeCard[] {
    if (!this.bindings || this.duelHandle <= 0) return [];
    const count = this.bindings.queryCount(this.duelHandle, controller, location);
    const cards: AuthoritativeCard[] = [];
    for (let sequence = 0; sequence < count; sequence += 1) {
      const card = this.tryQueryCard(location, sequence, controller);
      if (card) cards.push(this.toAuthoritativeCard(card, controller, location));
    }
    return cards;
  }

  private queryFixedZone(
    controller: 0 | 1,
    location: number,
    size: number,
  ): Array<AuthoritativeCard | null> {
    return Array.from({ length: size }, (_, sequence) => {
      const card = this.tryQueryCard(location, sequence, controller);
      return card ? this.toAuthoritativeCard(card, controller, location) : null;
    });
  }

  private toAuthoritativeCard(
    card: QueriedCard,
    controller: number,
    location: number,
  ): AuthoritativeCard {
    return {
      code: card.code,
      name: this.resolveCardName(card.code),
      controller,
      owner: card.owner,
      location,
      sequence: card.sequence,
      position: card.position,
      faceUp: (card.position & POS_FACEUP) !== 0,
      isPublic: card.isPublic,
      type: card.type,
      level: card.level,
      rank: card.rank,
      attack: card.attack,
      defense: card.defense,
    };
  }

  private parseFieldQuery(bytes: Uint8Array): {
    lifePoints: [number, number];
    chain: AuthoritativeChainLink[];
  } {
    let offset = 0;
    const requireBytes = (length: number): void => {
      if (offset + length > bytes.byteLength) throw new Error("Truncated ocgcore field query.");
    };
    const u8 = (): number => {
      requireBytes(1);
      return bytes[offset++]!;
    };
    const u32 = (): number => {
      requireBytes(4);
      const value = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
      offset += 4;
      return value;
    };
    const u64 = (): bigint => {
      requireBytes(8);
      const value = new DataView(bytes.buffer, bytes.byteOffset + offset, 8).getBigUint64(0, true);
      offset += 8;
      return value;
    };

    u32();
    const lifePoints: [number, number] = [0, 0];
    for (let player = 0; player < 2; player += 1) {
      lifePoints[player] = u32();
      for (let zone = 0; zone < 15; zone += 1) {
        if (u8() !== 0) {
          u8();
          u32();
        }
      }
      for (let count = 0; count < 6; count += 1) u32();
    }

    const chainCount = u32();
    const chain: AuthoritativeChainLink[] = [];
    for (let index = 0; index < chainCount; index += 1) {
      const cardCode = u32();
      const handlerController = u8();
      const handlerLocation = u8();
      const handlerSequence = u32();
      u32();
      const triggeringController = u8();
      u8();
      u32();
      const description = u64();
      chain.push({
        index: index + 1,
        cardCode,
        cardName: this.resolveCardName(cardCode),
        controller: triggeringController,
        location: handlerLocation,
        sequence: handlerSequence,
        description: this.resolveEffectText(description),
      });
      void handlerController;
    }
    return { lifePoints, chain };
  }

  private buildBoard(movedToField: boolean, duel: AuthoritativeDuelState): PlaybackFrame {
    const cards: PlaybackFrame["cards"] = [];
    for (const card of duel.players[0].hand) {
      cards.push({
        id: `ocgcore-p0-hand-${card.sequence}-${card.code}`,
        alias: this.displayAlias(card.code),
        name: card.name,
        kind: this.cardKind(card.type),
        ...(this.cardKind(card.type) === "monster" ? { level: card.level } : {}),
        zone: "H",
        faceUp: card.faceUp || card.controller === 0,
      });
    }
    for (const card of duel.players[0].monsterZones) {
      if (!card) continue;
      const fieldSlot = this.fieldSlotForSequence(card.sequence);
      if (!fieldSlot) continue;
      cards.push({
        id: `ocgcore-p0-mzone-${card.sequence}-${card.code}`,
        alias: this.displayAlias(card.code),
        name: card.name,
        kind: "monster",
        level: card.level,
        zone: "F",
        fieldSlot,
        faceUp: card.faceUp,
      });
    }
    for (const card of duel.players[0].spellTrapZones) {
      if (!card) continue;
      const fieldSlot = card.sequence < 5
        ? `S${card.sequence + 1}` as VisualFieldSlot
        : card.sequence === 5 ? "FIELD" : null;
      if (!fieldSlot) continue;
      cards.push({
        id: `ocgcore-p0-szone-${card.sequence}-${card.code}`,
        alias: this.displayAlias(card.code),
        name: card.name,
        kind: this.cardKind(card.type),
        zone: "F",
        fieldSlot,
        faceUp: card.faceUp,
      });
    }
    for (const card of duel.players[0].graveyard) {
      cards.push({
        id: `ocgcore-p0-grave-${card.sequence}-${card.code}`,
        alias: this.displayAlias(card.code),
        name: card.name,
        kind: this.cardKind(card.type),
        ...(this.cardKind(card.type) === "monster" ? { level: card.level } : {}),
        zone: "G",
        faceUp: true,
      });
    }

    const activeFieldCard = duel.players[0].monsterZones.find((card) => card?.code === this.activeCardCode) ?? null;
    const activeAlias = this.displayAlias(this.activeCardCode);
    const stateKey = [
      duel.turnCount,
      duel.phase,
      ...duel.players.map((player) => [
        player.lifePoints,
        player.deckCount,
        player.hand.map((card) => card.code).join(","),
        player.monsterZones.map((card) => card?.code ?? 0).join(","),
        player.spellTrapZones.map((card) => card?.code ?? 0).join(","),
        player.graveyard.map((card) => card.code).join(","),
      ].join(":")),
      duel.chain.map((link) => link.cardCode).join(","),
    ].join("-");

    return {
      key: `ocgcore-${stateKey}`,
      stepNumber: Math.max(0, this.currentTurnCount - 1),
      label: `${this.currentPhaseLabel()} · Player ${this.currentTurnPlayer + 1}`,
      expression: duel.chain.length > 0
        ? `CHAIN ${duel.chain.length}`
        : `${duel.players[0].hand.length} card${duel.players[0].hand.length === 1 ? "" : "s"} in hand`,
      lp: duel.players[0].lifePoints,
      cards,
      activeAliases: duel.chain.map((link) => this.displayAlias(link.cardCode)),
      movements: movedToField && activeFieldCard
        ? [{
            cardId: `ocgcore-p0-mzone-${activeFieldCard.sequence}-${activeFieldCard.code}`,
            alias: activeAlias,
            from: "H",
            to: "F",
          }]
        : [],
    };
  }

  private displayAlias(code: number): string {
    const aliases: Readonly<Record<number, string>> = {
      [this.activeCardCode]: this.activeCardAlias,
      [MITSURUGI_PRAYERS]: "PRAYERS",
      [MITSURUGI_SAJI]: "SAJI",
    };
    return aliases[code] ?? `C${code}`;
  }

  private cardKind(type: number): "monster" | "spell" | "trap" {
    if ((type & 0x04) !== 0) return "trap";
    if ((type & 0x02) !== 0) return "spell";
    return "monster";
  }

  private hasFieldCard(): boolean {
    return Boolean(this.bindings && this.duelHandle > 0 && this.bindings.queryCount(this.duelHandle, 0, LOCATION_MZONE) > 0);
  }

  private fieldSlotForSequence(sequence: number): VisualFieldSlot | null {
    if (sequence >= 0 && sequence < 5) return `M${sequence + 1}` as VisualFieldSlot;
    if (sequence === 5) return "EMZ1";
    if (sequence === 6) return "EMZ2";
    return null;
  }

  private tryQueryCard(location: number, sequence: number, controller: 0 | 1 = 0): QueriedCard | null {
    if (!this.bindings || this.duelHandle <= 0) return null;
    const bytes = this.readBuffer(this.bindings.queryCard, [
      this.duelHandle,
      QUERY_CARD_STATE,
      controller,
      location,
      sequence,
      0,
    ]);
    if (bytes.byteLength === 0) return null;
    try {
      return {
        code: queryUint32(bytes, QUERY_CODE),
        type: queryUint32(bytes, QUERY_TYPE),
        level: queryUint32(bytes, QUERY_LEVEL),
        rank: queryUint32(bytes, QUERY_RANK),
        attack: queryScalar(bytes, QUERY_ATTACK, 4, true),
        defense: queryScalar(bytes, QUERY_DEFENSE, 4, true),
        owner: queryScalar(bytes, QUERY_OWNER, 1),
        isPublic: queryScalar(bytes, QUERY_IS_PUBLIC, 1) !== 0,
        position: queryUint32(bytes, QUERY_POSITION),
        sequence,
      };
    } catch {
      return null;
    }
  }

  private readBuffer(reader: (...arguments_: number[]) => number, arguments_: number[]): Uint8Array {
    if (!this.module) throw new Error("The ocgcore module is not loaded.");
    const lengthPointer = this.module._malloc(4);
    try {
      this.module.HEAPU32[lengthPointer >>> 2] = 0;
      const pointer = reader(...arguments_, lengthPointer);
      const length = this.module.HEAPU32[lengthPointer >>> 2] ?? 0;
      if (pointer <= 0 || length <= 0) return new Uint8Array();
      return this.module.HEAPU8.slice(pointer, pointer + length);
    } finally {
      this.module._free(lengthPointer);
    }
  }

  private writeResponse(response: Uint8Array): void {
    if (!this.module || !this.bindings || this.duelHandle <= 0) {
      throw new Error("Cannot respond before duel allocation.");
    }
    const pointer = this.module._malloc(response.byteLength);
    try {
      this.module.HEAPU8.set(response, pointer);
      if (this.bindings.setResponse(this.duelHandle, pointer, response.byteLength) !== 1) {
        throw new Error("ocgcore rejected the choice response.");
      }
    } finally {
      this.module._free(pointer);
    }
  }

  private reset(events: EngineEvent[]): void {
    this.destroyDuel();
    this.bindings?.clearCardData();
    this.scriptBindings?.clearScripts();
    this.scriptBindings?.clearLog();
    this.module = null;
    this.bindings = null;
    this.scriptBindings = null;
    this.pendingPrompt = null;
    this.currentSnapshot = {
      phase: "idle",
      statusMessage: "Engine reset",
      engineVersion: null,
      stepValue: 0,
      board: null,
      duel: null,
      prompt: null,
    };
    events.push(
      { type: "status", phase: "idle", message: this.currentSnapshot.statusMessage },
      { type: "log", level: "info", message: "Engine reset", detail: "The real duel instance was destroyed and can be initialized again." },
    );
  }

  private destroyDuel(): void {
    if (this.bindings && this.duelHandle > 0) this.bindings.destroy(this.duelHandle);
    this.duelHandle = 0;
  }
}
