import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { pubKeyAddress, scriptAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { feeConfigData, settingsDatumData } from "./data.js";
import { feeAddressProblem } from "./feeAddress.js";

// A test-only bech32 encoder, to write addresses Mesh won't (wrong lengths, pointers).
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(values: number[]) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}
function encode(prefix: string, bytes: number[]) {
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) words.push((acc >> (bits -= 5)) & 31);
  }
  if (bits) words.push((acc << (5 - bits)) & 31);
  const expand = [...prefix].map((c) => c.charCodeAt(0) >> 5).concat([0], [...prefix].map((c) => c.charCodeAt(0) & 31));
  const mod = polymod(expand.concat(words, [0, 0, 0, 0, 0, 0])) ^ 1;
  const check = Array.from({ length: 6 }, (_, i) => (mod >> (5 * (5 - i))) & 31);
  return `${prefix}1${[...words, ...check].map((w) => CHARSET[w]).join("")}`;
}
const h = (n: number, b = 0xab) => Array(n).fill(b);

// Review R1 (12-11): the settings contract accepts a fee address no output can
// reach, which would stop every claim that owes a fee. Until the contract
// checks it (after the hackathon), every settings datum written here does.
describe("fee address guard (review R1)", () => {
  const key = "11".repeat(28);
  it("accepts base, enterprise and script addresses from Mesh", () => {
    expect(feeAddressProblem(serializeAddressObj(pubKeyAddress(key), 0))).toBeNull();
    expect(feeAddressProblem(serializeAddressObj(pubKeyAddress(key, key), 0))).toBeNull();
    expect(feeAddressProblem(serializeAddressObj(scriptAddress(key), 0))).toBeNull();
    expect(feeAddressProblem(encode("addr_test", [0x60, ...h(28)]))).toBeNull();
    expect(feeAddressProblem(encode("addr", [0x61, ...h(28)]), "mainnet")).toBeNull();
  });
  it("refuses a 2-byte or 29-byte key hash, a short stake hash, a pointer, a reward or Byron address, another network, a bad checksum", () => {
    const bad = {
      twoByteHash: encode("addr_test", [0x60, 0xab, 0xcd]),
      longHash: encode("addr_test", [0x60, ...h(29)]),
      shortStake: encode("addr_test", [0x00, ...h(28), 0xab, 0xcd]),
      pointer: encode("addr_test", [0x40, ...h(28), 1, 2, 3]),
      reward: encode("stake_test", [0xe0, ...h(28)]),
      rewardUnderAddrPrefix: encode("addr_test", [0xe0, ...h(28)]),
      byronHeader: encode("addr_test", [0x80, ...h(28)]),
      mainnetHeader: encode("addr_test", [0x61, ...h(28)]),
      mainnetPrefix: encode("addr", [0x61, ...h(28)]),
      badChecksum: serializeAddressObj(pubKeyAddress(key), 0).slice(0, -1) + "q",
      empty: "",
    };
    for (const [name, a] of Object.entries(bad)) expect(feeAddressProblem(a), name).not.toBeNull();
  });
  it("the settings datum encoder refuses them before anything is built", () => {
    expect(() => settingsDatumData({ feeBps: 50, feeAddress: encode("addr_test", [0x40, ...h(28), 1, 2, 3]) })).toThrow(/pointer/);
    expect(() => feeConfigData({ feeBps: 50, feeAddress: encode("stake_test", [0xe0, ...h(28)]) })).toThrow(/payment address/);
    expect(() => settingsDatumData({ feeBps: 50, feeAddress: serializeAddressObj(pubKeyAddress(key), 0) })).not.toThrow();
  });
  it("is deploy's feeAddress.ts byte for byte", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const theirs = resolve(here, "..", "..", "..", "deploy", "src", "feeAddress.ts");
    // Components are standalone: without a deploy component there is nothing to match.
    if (!existsSync(theirs)) return;
    expect(readFileSync(resolve(here, "feeAddress.ts"), "utf-8")).toBe(readFileSync(theirs, "utf-8"));
  });
});
