import type {
  EngineActionPrompt,
  EnginePromptOption,
} from "./engine-protocol.js";

export interface OcgcorePacket {
  type: number;
  payload: Uint8Array;
  packetBytes: number;
}

export interface OcgcorePromptChoice {
  optionId: string;
  response: Uint8Array;
}

export interface DecodedOcgcorePrompt {
  prompt: EngineActionPrompt;
  choices: OcgcorePromptChoice[];
}

export interface OcgcoreCardLocation {
  controller: number;
  location: number;
  sequence: number;
  position: number;
}

export interface OcgcoreTextResolver {
  cardName(code: number): string;
  effectText(description: bigint): string;
}

export const OCGCORE_MESSAGE_NAMES: Readonly<Record<number, string>> = {
  1: "MSG_RETRY",
  2: "MSG_HINT",
  3: "MSG_WAITING",
  4: "MSG_START",
  5: "MSG_WIN",
  6: "MSG_UPDATE_DATA",
  7: "MSG_UPDATE_CARD",
  8: "MSG_REQUEST_DECK",
  10: "MSG_SELECT_BATTLECMD",
  11: "MSG_SELECT_IDLECMD",
  12: "MSG_SELECT_EFFECTYN",
  13: "MSG_SELECT_YESNO",
  14: "MSG_SELECT_OPTION",
  15: "MSG_SELECT_CARD",
  16: "MSG_SELECT_CHAIN",
  18: "MSG_SELECT_PLACE",
  19: "MSG_SELECT_POSITION",
  20: "MSG_SELECT_TRIBUTE",
  23: "MSG_SELECT_SUM",
  26: "MSG_SELECT_UNSELECT_CARD",
  40: "MSG_NEW_TURN",
  41: "MSG_NEW_PHASE",
  50: "MSG_MOVE",
  60: "MSG_SUMMONING",
  61: "MSG_SUMMONED",
  62: "MSG_SPSUMMONING",
  63: "MSG_SPSUMMONED",
  70: "MSG_CHAINING",
  71: "MSG_CHAINED",
  72: "MSG_CHAIN_SOLVING",
  73: "MSG_CHAIN_SOLVED",
  74: "MSG_CHAIN_END",
  90: "MSG_DRAW",
};

const LOCATION_NAMES: Readonly<Record<number, string>> = {
  0x01: "Deck",
  0x02: "Hand",
  0x04: "Monster Zone",
  0x08: "Spell & Trap Zone",
  0x10: "GY",
  0x20: "Banished",
  0x40: "Extra Deck",
};

const POSITION_OPTIONS = [
  { value: 0x01, label: "Face-up Attack" },
  { value: 0x02, label: "Face-down Attack" },
  { value: 0x04, label: "Face-up Defense" },
  { value: 0x08, label: "Face-down Defense" },
] as const;

class PacketReader {
  private offset = 1;

  constructor(private readonly bytes: Uint8Array) {}

  get remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  u8(): number {
    this.require(1);
    return this.bytes[this.offset++]!;
  }

  u16(): number {
    this.require(2);
    const value = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 2).getUint16(0, true);
    this.offset += 2;
    return value;
  }

  u32(): number {
    this.require(4);
    const value = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 4).getUint32(0, true);
    this.offset += 4;
    return value;
  }

  u64(): bigint {
    this.require(8);
    const value = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 8).getBigUint64(0, true);
    this.offset += 8;
    return value;
  }

  location(): OcgcoreCardLocation {
    return {
      controller: this.u8(),
      location: this.u8(),
      sequence: this.u32(),
      position: this.u32(),
    };
  }

  private require(length: number): void {
    if (this.remaining < length) {
      throw new Error(`Truncated ocgcore message: needed ${length} bytes, found ${this.remaining}.`);
    }
  }
}

function uint32Response(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

function int32Response(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return bytes;
}

function selectedCardsResponse(indices: number[]): Uint8Array {
  const bytes = new Uint8Array(8 + indices.length);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 2, true);
  view.setUint32(4, indices.length, true);
  indices.forEach((index, offset) => {
    bytes[8 + offset] = index;
  });
  return bytes;
}

function locationLabel(location: OcgcoreCardLocation): string {
  const name = LOCATION_NAMES[location.location] ?? `Location 0x${location.location.toString(16)}`;
  return `${name} ${location.sequence + 1}`;
}

function cardOption(
  code: number,
  location: OcgcoreCardLocation,
  resolver: OcgcoreTextResolver,
): { label: string; detail: string } {
  return {
    label: resolver.cardName(code),
    detail: `Player ${location.controller + 1} · ${locationLabel(location)}`,
  };
}

function combinations(count: number, min: number, max: number, limit = 64): number[][] {
  const output: number[][] = [];
  const current: number[] = [];
  const visit = (start: number, wanted: number): void => {
    if (output.length >= limit) return;
    if (current.length === wanted) {
      output.push([...current]);
      return;
    }
    for (let index = start; index < count; index += 1) {
      current.push(index);
      visit(index + 1, wanted);
      current.pop();
      if (output.length >= limit) return;
    }
  };
  for (let size = min; size <= Math.min(max, count); size += 1) visit(0, size);
  return output;
}

interface SelectableCard {
  code: number;
  location: OcgcoreCardLocation;
  value?: number;
}

function decodeBattleCommand(reader: PacketReader, resolver: OcgcoreTextResolver): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const options: EnginePromptOption[] = [];
  const choices: OcgcorePromptChoice[] = [];
  const activationCount = reader.u32();
  for (let index = 0; index < activationCount; index += 1) {
    const code = reader.u32();
    const location = reader.location();
    const description = reader.u64();
    reader.u8();
    const optionId = `battle-effect-${index}`;
    options.push({
      id: optionId,
      label: `Activate ${resolver.cardName(code)}`,
      detail: `${resolver.effectText(description)} · ${locationLabel(location)}`,
    });
    choices.push({ optionId, response: uint32Response(index << 16) });
  }

  const attackerCount = reader.u32();
  for (let index = 0; index < attackerCount; index += 1) {
    const code = reader.u32();
    const controller = reader.u8();
    const location = reader.u8();
    const sequence = reader.u32();
    const canAttackDirectly = reader.u8() !== 0;
    const optionId = `battle-attack-${index}`;
    options.push({
      id: optionId,
      label: `Attack with ${resolver.cardName(code)}`,
      detail: `${locationLabel({ controller, location, sequence, position: 0 })}${canAttackDirectly ? " · Direct attack available" : ""}`,
    });
    choices.push({ optionId, response: uint32Response((index << 16) | 1) });
  }

  if (reader.u8() !== 0) {
    options.push({ id: "phase-main-2", label: "Enter Main Phase 2", detail: "Finish the Battle Phase." });
    choices.push({ optionId: "phase-main-2", response: uint32Response(2) });
  }
  if (reader.u8() !== 0) {
    options.push({ id: "phase-end", label: "End turn", detail: "Proceed from the Battle Phase to the End Phase." });
    choices.push({ optionId: "phase-end", response: uint32Response(3) });
  }
  if (options.length === 0) return null;
  return {
    prompt: {
      id: `battle-command-player-${player}`,
      title: `Player ${player + 1}: choose a Battle Phase action`,
      detail: `${options.length} legal Battle Phase action${options.length === 1 ? "" : "s"} reported by ocgcore.`,
      kind: "phase",
      cardCode: null,
      options,
    },
    choices,
  };
}

function cardSelectionPrompt(
  packetType: number,
  player: number,
  cancelable: boolean,
  min: number,
  max: number,
  cards: SelectableCard[],
  resolver: OcgcoreTextResolver,
): DecodedOcgcorePrompt | null {
  const selections = combinations(cards.length, min, max);
  const options: EnginePromptOption[] = selections.map((indices) => {
    const labels = indices.map((index) => resolver.cardName(cards[index]!.code));
    const optionId = `cards-${indices.join("-")}`;
    return {
      id: optionId,
      label: labels.join(" + ") || "Select no cards",
      detail: indices.map((index) => cardOption(cards[index]!.code, cards[index]!.location, resolver).detail).join("; ") || null,
    };
  });
  const choices: OcgcorePromptChoice[] = selections.map((indices) => ({
    optionId: `cards-${indices.join("-")}`,
    response: selectedCardsResponse(indices),
  }));
  if (cancelable) {
    options.push({ id: "cancel", label: "Cancel", detail: "Decline this selection." });
    choices.push({ optionId: "cancel", response: int32Response(-1) });
  }
  if (options.length === 0) return null;
  return {
    prompt: {
      id: `select-cards-${packetType}-player-${player}`,
      title: min === max ? `Select ${min} card${min === 1 ? "" : "s"}` : `Select ${min}–${max} cards`,
      detail: `ocgcore is waiting for Player ${player + 1} to choose from ${cards.length} legal card${cards.length === 1 ? "" : "s"}.`,
      kind: "cards",
      cardCode: cards.length === 1 ? cards[0]!.code : null,
      options,
    },
    choices,
  };
}

function decodeIdleCommand(reader: PacketReader, resolver: OcgcoreTextResolver): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const options: EnginePromptOption[] = [];
  const choices: OcgcorePromptChoice[] = [];
  const actionGroups = [
    { type: 0, count: reader.u32(), label: "Normal Summon", sequenceBytes: 4 },
    { type: 1, count: 0, label: "Special Summon", sequenceBytes: 4 },
    { type: 2, count: 0, label: "Change position", sequenceBytes: 1 },
    { type: 3, count: 0, label: "Set monster", sequenceBytes: 4 },
    { type: 4, count: 0, label: "Set Spell/Trap", sequenceBytes: 4 },
  ];
  for (let groupIndex = 0; groupIndex < actionGroups.length; groupIndex += 1) {
    const group = actionGroups[groupIndex]!;
    if (groupIndex > 0) group.count = reader.u32();
    for (let index = 0; index < group.count; index += 1) {
      const code = reader.u32();
      const controller = reader.u8();
      const location = reader.u8();
      const sequence = group.sequenceBytes === 1 ? reader.u8() : reader.u32();
      const optionId = `idle-${group.type}-${index}`;
      options.push({
        id: optionId,
        label: `${group.label} ${resolver.cardName(code)}`,
        detail: `Player ${controller + 1} · ${LOCATION_NAMES[location] ?? "card"} ${sequence + 1}`,
      });
      choices.push({ optionId, response: uint32Response((index << 16) | group.type) });
    }
  }

  const activationCount = reader.u32();
  for (let index = 0; index < activationCount; index += 1) {
    const code = reader.u32();
    const controller = reader.u8();
    const location = reader.u8();
    const sequence = reader.u32();
    const description = reader.u64();
    reader.u8();
    const optionId = `idle-5-${index}`;
    options.push({
      id: optionId,
      label: `Activate ${resolver.cardName(code)}`,
      detail: `${resolver.effectText(description)} · Player ${controller + 1} · ${LOCATION_NAMES[location] ?? "card"} ${sequence + 1}`,
    });
    choices.push({ optionId, response: uint32Response((index << 16) | 5) });
  }

  if (reader.u8() !== 0) {
    options.push({ id: "phase-battle", label: "Enter Battle Phase", detail: "Finish Main Phase 1." });
    choices.push({ optionId: "phase-battle", response: uint32Response(6) });
  }
  if (reader.u8() !== 0) {
    options.push({ id: "phase-end", label: "End turn", detail: "Proceed to the End Phase." });
    choices.push({ optionId: "phase-end", response: uint32Response(7) });
  }
  if (reader.u8() !== 0) {
    options.push({ id: "shuffle-hand", label: "Shuffle hand", detail: "Use the core's debug hand-shuffle action." });
    choices.push({ optionId: "shuffle-hand", response: uint32Response(8) });
  }
  if (options.length === 0) return null;
  return {
    prompt: {
      id: `idle-command-player-${player}`,
      title: `Player ${player + 1}: choose an action`,
      detail: `${options.length} legal action${options.length === 1 ? "" : "s"} reported by ocgcore.`,
      kind: "action",
      cardCode: null,
      options,
    },
    choices,
  };
}

function decodeYesNo(
  reader: PacketReader,
  resolver: OcgcoreTextResolver,
  effectSpecific: boolean,
): DecodedOcgcorePrompt {
  const player = reader.u8();
  let cardCode: number | null = null;
  let detail: string;
  if (effectSpecific) {
    cardCode = reader.u32();
    const location = reader.location();
    detail = `${resolver.effectText(reader.u64())} · ${locationLabel(location)}`;
  } else {
    detail = resolver.effectText(reader.u64());
  }
  return {
    prompt: {
      id: `${effectSpecific ? "effect-" : ""}yes-no-player-${player}`,
      title: effectSpecific && cardCode !== null
        ? `Use ${resolver.cardName(cardCode)}?`
        : `Player ${player + 1}: confirm`,
      detail,
      kind: "yes-no",
      cardCode,
      options: [
        { id: "yes", label: "Yes", detail: null },
        { id: "no", label: "No", detail: null },
      ],
    },
    choices: [
      { optionId: "yes", response: int32Response(1) },
      { optionId: "no", response: int32Response(0) },
    ],
  };
}

function decodeOption(reader: PacketReader, resolver: OcgcoreTextResolver): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const count = reader.u8();
  const options: EnginePromptOption[] = [];
  const choices: OcgcorePromptChoice[] = [];
  for (let index = 0; index < count; index += 1) {
    const description = reader.u64();
    const optionId = `option-${index}`;
    options.push({ id: optionId, label: resolver.effectText(description), detail: null });
    choices.push({ optionId, response: int32Response(index) });
  }
  if (options.length === 0) return null;
  return {
    prompt: {
      id: `select-option-player-${player}`,
      title: `Player ${player + 1}: choose an effect`,
      detail: "Only effect modes currently legal in ocgcore are shown.",
      kind: "option",
      cardCode: null,
      options,
    },
    choices,
  };
}

function decodeCards(
  packetType: number,
  reader: PacketReader,
  resolver: OcgcoreTextResolver,
): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const cancelable = reader.u8() !== 0;
  const min = reader.u32();
  const max = reader.u32();
  const count = reader.u32();
  const cards: SelectableCard[] = [];
  for (let index = 0; index < count; index += 1) {
    const code = reader.u32();
    const location = reader.location();
    if (packetType === 20) reader.u8();
    cards.push({ code, location });
  }
  return cardSelectionPrompt(packetType, player, cancelable, min, max, cards, resolver);
}

function decodeUnselect(reader: PacketReader, resolver: OcgcoreTextResolver): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const finishable = reader.u8() !== 0;
  const cancelable = reader.u8() !== 0;
  const min = reader.u32();
  const max = reader.u32();
  const selectableCount = reader.u32();
  const cards: Array<SelectableCard & { selected: boolean }> = [];
  for (let index = 0; index < selectableCount; index += 1) {
    cards.push({ code: reader.u32(), location: reader.location(), selected: false });
  }
  const selectedCount = reader.u32();
  for (let index = 0; index < selectedCount; index += 1) {
    cards.push({ code: reader.u32(), location: reader.location(), selected: true });
  }
  const options: EnginePromptOption[] = cards.map((card, index) => ({
    id: `toggle-card-${index}`,
    label: `${card.selected ? "Unselect" : "Select"} ${resolver.cardName(card.code)}`,
    detail: cardOption(card.code, card.location, resolver).detail,
  }));
  const choices: OcgcorePromptChoice[] = cards.map((_, index) => {
    const response = new Uint8Array(8);
    const view = new DataView(response.buffer);
    view.setInt32(0, 1, true);
    view.setInt32(4, index, true);
    return { optionId: `toggle-card-${index}`, response };
  });
  if (finishable || cancelable || min === 0) {
    options.push({
      id: "finish-selection",
      label: finishable ? "Finish selection" : "Cancel",
      detail: `${min}–${max} cards are allowed.`,
    });
    choices.push({ optionId: "finish-selection", response: int32Response(-1) });
  }
  if (options.length === 0) return null;
  return {
    prompt: {
      id: `select-unselect-player-${player}`,
      title: `Player ${player + 1}: build the selection`,
      detail: "Toggle one legal card at a time, then finish when the requirement is satisfied.",
      kind: "cards",
      cardCode: null,
      options,
    },
    choices,
  };
}

function sumValues(value: number): number[] {
  const low = value & 0xffff;
  const high = value >>> 16;
  return high > 0 && high !== low ? [low, high] : [low];
}

function possibleSums(values: number[]): number[] {
  let totals = [0];
  for (const value of values) {
    const next = new Set<number>();
    for (const total of totals) {
      for (const contribution of sumValues(value)) next.add(total + contribution);
    }
    totals = [...next];
  }
  return totals;
}

function decodeSum(reader: PacketReader, resolver: OcgcoreTextResolver): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const atLeast = reader.u8() !== 0;
  const target = reader.u32();
  const min = reader.u32();
  const max = reader.u32();
  const mustCount = reader.u32();
  const mustSelect: SelectableCard[] = [];
  for (let index = 0; index < mustCount; index += 1) {
    mustSelect.push({ code: reader.u32(), location: reader.location(), value: reader.u32() });
  }
  const count = reader.u32();
  const cards: SelectableCard[] = [];
  for (let index = 0; index < count; index += 1) {
    cards.push({ code: reader.u32(), location: reader.location(), value: reader.u32() });
  }

  const mustValues = mustSelect.map((card) => card.value ?? 0);
  const selections = combinations(cards.length, min, max || cards.length)
    .filter((indices) => possibleSums([
      ...mustValues,
      ...indices.map((index) => cards[index]!.value ?? 0),
    ]).some((total) => atLeast ? total >= target : total === target));
  if (selections.length === 0) return null;

  const options = selections.map((indices) => ({
    id: `sum-${indices.join("-")}`,
    label: indices.map((index) => resolver.cardName(cards[index]!.code)).join(" + ") || "Use required cards",
    detail: [
      mustSelect.length > 0
        ? `Required: ${mustSelect.map((card) => resolver.cardName(card.code)).join(" + ")}`
        : null,
      `${atLeast ? "At least" : "Exactly"} ${target}`,
    ].filter(Boolean).join(" · "),
  }));
  return {
    prompt: {
      id: `select-sum-player-${player}`,
      title: `Player ${player + 1}: select cards totaling ${atLeast ? "at least " : ""}${target}`,
      detail: `${cards.length} selectable card${cards.length === 1 ? "" : "s"} satisfy ocgcore's sum requirement.`,
      kind: "cards",
      cardCode: cards.length === 1 ? cards[0]!.code : null,
      options,
    },
    choices: selections.map((indices) => ({
      optionId: `sum-${indices.join("-")}`,
      response: selectedCardsResponse(indices),
    })),
  };
}

function decodeChain(reader: PacketReader, resolver: OcgcoreTextResolver): DecodedOcgcorePrompt {
  const player = reader.u8();
  reader.u8();
  const forced = reader.u8() !== 0;
  reader.u32();
  reader.u32();
  const count = reader.u32();
  const options: EnginePromptOption[] = [];
  const choices: OcgcorePromptChoice[] = [];
  let firstCardCode: number | null = null;
  for (let index = 0; index < count; index += 1) {
    const code = reader.u32();
    firstCardCode ??= code;
    const location = reader.location();
    const description = reader.u64();
    reader.u8();
    const optionId = `chain-${index}`;
    options.push({
      id: optionId,
      label: `Chain ${resolver.cardName(code)}`,
      detail: `${resolver.effectText(description)} · ${locationLabel(location)}`,
    });
    choices.push({ optionId, response: int32Response(index) });
  }
  if (!forced) {
    options.push({ id: "chain-pass", label: "Pass", detail: "Do not add another Chain Link." });
    choices.push({ optionId: "chain-pass", response: int32Response(-1) });
  }
  return {
    prompt: {
      id: `select-chain-player-${player}`,
      title: `Player ${player + 1}: respond to the Chain`,
      detail: forced ? "ocgcore requires a Chain Link." : "Add a legal Chain Link or pass priority.",
      kind: "chain",
      cardCode: count === 1 ? firstCardCode : null,
      options,
    },
    choices,
  };
}

function decodePlace(reader: PacketReader): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const count = reader.u8();
  const unavailable = reader.u32();
  if (reader.remaining >= 4) reader.u32();
  if (count !== 1) return null;
  const options: EnginePromptOption[] = [];
  const choices: OcgcorePromptChoice[] = [];
  const groups = [
    { shift: 0, controller: player, location: 0x04, size: 7, prefix: "M" },
    { shift: 8, controller: player, location: 0x08, size: 8, prefix: "S/T" },
    { shift: 16, controller: 1 - player, location: 0x04, size: 7, prefix: "Opponent M" },
    { shift: 24, controller: 1 - player, location: 0x08, size: 8, prefix: "Opponent S/T" },
  ];
  for (const group of groups) {
    for (let sequence = 0; sequence < group.size; sequence += 1) {
      if ((unavailable & (1 << (group.shift + sequence))) !== 0) continue;
      const optionId = `place-${group.controller}-${group.location}-${sequence}`;
      options.push({ id: optionId, label: `${group.prefix}${sequence + 1}`, detail: `Player ${group.controller + 1}` });
      choices.push({ optionId, response: Uint8Array.from([group.controller, group.location, sequence]) });
    }
  }
  if (options.length === 0) return null;
  return {
    prompt: {
      id: `select-place-player-${player}`,
      title: `Player ${player + 1}: choose a zone`,
      detail: "Only zones allowed by ocgcore's placement mask are shown.",
      kind: "zone",
      cardCode: null,
      options,
    },
    choices,
  };
}

function decodePosition(reader: PacketReader, resolver: OcgcoreTextResolver): DecodedOcgcorePrompt | null {
  const player = reader.u8();
  const code = reader.u32();
  const allowed = reader.u8();
  const positions = POSITION_OPTIONS.filter((position) => (allowed & position.value) !== 0);
  if (positions.length === 0) return null;
  return {
    prompt: {
      id: `select-position-${code}-player-${player}`,
      title: `Choose ${resolver.cardName(code)}'s position`,
      detail: `Player ${player + 1} must choose one position allowed by ocgcore.`,
      kind: "position",
      cardCode: code,
      options: positions.map((position) => ({ id: `position-${position.value}`, label: position.label, detail: null })),
    },
    choices: positions.map((position) => ({
      optionId: `position-${position.value}`,
      response: uint32Response(position.value),
    })),
  };
}

export function parseOcgcorePackets(bytes: Uint8Array): OcgcorePacket[] {
  const packets: OcgcorePacket[] = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    if (offset + 4 > bytes.byteLength) throw new Error(`Truncated ocgcore packet header at byte ${offset}.`);
    const packetBytes = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
    if (packetBytes < 1 || offset + 4 + packetBytes > bytes.byteLength) {
      throw new Error(`Malformed ocgcore packet length ${packetBytes} at byte ${offset}.`);
    }
    const payload = bytes.slice(offset + 4, offset + 4 + packetBytes);
    packets.push({ type: payload[0]!, payload, packetBytes });
    offset += 4 + packetBytes;
  }
  return packets;
}

export function decodeOcgcorePrompt(
  packet: OcgcorePacket,
  resolver: OcgcoreTextResolver,
): DecodedOcgcorePrompt | null {
  const reader = new PacketReader(packet.payload);
  if (packet.type === 10) return decodeBattleCommand(reader, resolver);
  if (packet.type === 11) return decodeIdleCommand(reader, resolver);
  if (packet.type === 12) return decodeYesNo(reader, resolver, true);
  if (packet.type === 13) return decodeYesNo(reader, resolver, false);
  if (packet.type === 14) return decodeOption(reader, resolver);
  if (packet.type === 15 || packet.type === 20) return decodeCards(packet.type, reader, resolver);
  if (packet.type === 16) return decodeChain(reader, resolver);
  if (packet.type === 18) return decodePlace(reader);
  if (packet.type === 19) return decodePosition(reader, resolver);
  if (packet.type === 23) return decodeSum(reader, resolver);
  if (packet.type === 26) return decodeUnselect(reader, resolver);
  return null;
}

export function phaseName(phase: number): string {
  const names: Readonly<Record<number, string>> = {
    0x01: "Draw Phase",
    0x02: "Standby Phase",
    0x04: "Main Phase 1",
    0x08: "Battle Start",
    0x10: "Battle Step",
    0x20: "Damage Step",
    0x40: "Damage Calculation",
    0x80: "Battle Phase",
    0x100: "Main Phase 2",
    0x200: "End Phase",
  };
  return names[phase] ?? `Phase 0x${phase.toString(16)}`;
}
