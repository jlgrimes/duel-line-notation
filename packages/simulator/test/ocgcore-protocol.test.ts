import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeOcgcorePrompt,
  parseOcgcorePackets,
  phaseName,
  type OcgcorePacket,
  type OcgcoreTextResolver,
} from "../src/ocgcore-protocol.js";

class Writer {
  readonly bytes: number[] = [];

  u8(value: number): this {
    this.bytes.push(value & 0xff);
    return this;
  }

  u32(value: number): this {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
    this.bytes.push(...bytes);
    return this;
  }

  u64(value: bigint): this {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, value, true);
    this.bytes.push(...bytes);
    return this;
  }

  location(controller: number, location: number, sequence: number, position = 0): this {
    return this.u8(controller).u8(location).u32(sequence).u32(position);
  }

  packet(type: number): OcgcorePacket {
    const payload = Uint8Array.from([type, ...this.bytes]);
    return { type, payload, packetBytes: payload.byteLength };
  }
}

const names = new Map([
  [40543231, "Mitsurugi no Mikoto, Aramasa"],
  [45171524, "Mitsurugi Prayers"],
  [18176525, "Mitsurugi no Mikoto, Saji"],
]);

const resolver: OcgcoreTextResolver = {
  cardName(code) {
    return names.get(code) ?? `Card ${code}`;
  },
  effectText(description) {
    const code = Number(description >> 20n);
    return code === 45171524 ? "Search or Special Summon" : `Effect ${description}`;
  },
};

function responseUint32(prompt: ReturnType<typeof decodeOcgcorePrompt>, optionId: string): number {
  const response = prompt?.choices.find((choice) => choice.optionId === optionId)?.response;
  assert.ok(response);
  return new DataView(response.buffer, response.byteOffset, response.byteLength).getUint32(0, true);
}

test("idle command exposes summons, effects, and phase transitions", () => {
  const description = (45171524n << 20n) | 0n;
  const packet = new Writer()
    .u8(0)
    .u32(1).u32(40543231).u8(0).u8(0x02).u32(0)
    .u32(0)
    .u32(0)
    .u32(0)
    .u32(0)
    .u32(1).u32(45171524).u8(0).u8(0x02).u32(1).u64(description).u8(0)
    .u8(1).u8(1).u8(0)
    .packet(11);

  const decoded = decodeOcgcorePrompt(packet, resolver);

  assert.equal(decoded?.prompt.kind, "action");
  assert.deepEqual(
    decoded?.prompt.options.map((option) => option.label),
    [
      "Normal Summon Mitsurugi no Mikoto, Aramasa",
      "Activate Mitsurugi Prayers",
      "Enter Battle Phase",
      "End turn",
    ],
  );
  assert.equal(responseUint32(decoded, "idle-0-0"), 0);
  assert.equal(responseUint32(decoded, "idle-5-0"), 5);
  assert.equal(responseUint32(decoded, "phase-battle"), 6);
  assert.equal(responseUint32(decoded, "phase-end"), 7);
});

test("effect confirmation and chain windows preserve exact response values", () => {
  const description = 40543231n << 20n;
  const effectYesNo = decodeOcgcorePrompt(
    new Writer().u8(0).u32(40543231).location(0, 0x04, 0, 1).u64(description).packet(12),
    resolver,
  );
  assert.equal(effectYesNo?.prompt.kind, "yes-no");
  assert.equal(responseUint32(effectYesNo, "yes"), 1);
  assert.equal(responseUint32(effectYesNo, "no"), 0);

  const chain = decodeOcgcorePrompt(
    new Writer()
      .u8(1).u8(0).u8(0).u32(0).u32(0).u32(1)
      .u32(45171524).location(0, 0x08, 0, 5).u64(45171524n << 20n).u8(0)
      .packet(16),
    resolver,
  );
  assert.equal(chain?.prompt.kind, "chain");
  assert.match(chain?.prompt.options[0]?.label ?? "", /Mitsurugi Prayers/);
  assert.equal(new DataView(
    chain!.choices.find((choice) => choice.optionId === "chain-pass")!.response.buffer,
  ).getInt32(0, true), -1);
});

test("card-selection responses use ocgcore's compact indexed format", () => {
  const decoded = decodeOcgcorePrompt(
    new Writer()
      .u8(0).u8(0).u32(1).u32(1).u32(2)
      .u32(18176525).location(0, 0x01, 0)
      .u32(40543231).location(0, 0x10, 0)
      .packet(15),
    resolver,
  );

  assert.equal(decoded?.prompt.kind, "cards");
  assert.equal(decoded?.choices.length, 2);
  const response = decoded!.choices[0]!.response;
  assert.equal(new DataView(response.buffer).getInt32(0, true), 2);
  assert.equal(new DataView(response.buffer).getUint32(4, true), 1);
  assert.equal(response[8], 0);
});

test("Battle Phase commands expose attacks and phase transitions", () => {
  const decoded = decodeOcgcorePrompt(
    new Writer()
      .u8(0)
      .u32(0)
      .u32(1).u32(40543231).u8(0).u8(0x04).u32(0).u8(1)
      .u8(1).u8(1)
      .packet(10),
    resolver,
  );

  assert.equal(decoded?.prompt.kind, "phase");
  assert.deepEqual(decoded?.prompt.options.map((option) => option.label), [
    "Attack with Mitsurugi no Mikoto, Aramasa",
    "Enter Main Phase 2",
    "End turn",
  ]);
  assert.equal(responseUint32(decoded, "battle-attack-0"), 1);
  assert.equal(responseUint32(decoded, "phase-main-2"), 2);
  assert.equal(responseUint32(decoded, "phase-end"), 3);
});

test("sum selection only offers combinations accepted by the core requirement", () => {
  const decoded = decodeOcgcorePrompt(
    new Writer()
      .u8(0).u8(0).u32(8).u32(1).u32(2)
      .u32(0)
      .u32(3)
      .u32(40543231).location(0, 0x02, 0).u32(4)
      .u32(18176525).location(0, 0x02, 1).u32(4)
      .u32(45171524).location(0, 0x02, 2).u32(1)
      .packet(23),
    resolver,
  );

  assert.equal(decoded?.prompt.kind, "cards");
  assert.deepEqual(decoded?.prompt.options.map((option) => option.label), [
    "Mitsurugi no Mikoto, Aramasa + Mitsurugi no Mikoto, Saji",
  ]);
  const response = decoded!.choices[0]!.response;
  assert.equal(new DataView(response.buffer).getUint32(4, true), 2);
  assert.deepEqual([...response.slice(8)], [0, 1]);
});

test("packet framing and phase names are decoded centrally", () => {
  const payload = Uint8Array.from([41, 4, 0]);
  const framed = new Uint8Array(4 + payload.byteLength);
  new DataView(framed.buffer).setUint32(0, payload.byteLength, true);
  framed.set(payload, 4);

  assert.deepEqual(parseOcgcorePackets(framed).map((packet) => packet.type), [41]);
  assert.equal(phaseName(0x04), "Main Phase 1");
  assert.throws(() => parseOcgcorePackets(framed.slice(0, -1)), /Malformed ocgcore packet length/);
});
