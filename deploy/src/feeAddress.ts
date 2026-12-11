// Is a fee address one an output can ever be paid to? The fee settings
// contract checks only the rate, so an address no output can reach (a
// credential hash that isn't 28 bytes, a pointer or reward address) would be
// accepted and then make every fee-owing claim in every pot fail until the
// settings key fixes it, with at least a day's notice (SECURITY.md). Every
// settings datum this repo writes goes through this check first.
//
// The source is deploy/src/feeAddress.ts; off-chain/src/payday/feeAddress.ts
// is a byte-for-byte copy (components share no code; a test in off-chain
// checks the copy). Change the deploy file, then copy it over.

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

/** Bech32 (BIP-173) decode with checksum check; null if it isn't valid bech32. */
function bech32Bytes(text: string): { prefix: string; bytes: number[] } | null {
  if (text !== text.toLowerCase() || text.length > 1023) return null;
  const sep = text.lastIndexOf("1");
  if (sep < 1 || sep + 7 > text.length) return null;
  const prefix = text.slice(0, sep);
  const data: number[] = [];
  for (const c of text.slice(sep + 1)) {
    const v = CHARSET.indexOf(c);
    if (v < 0) return null;
    data.push(v);
  }
  const expand = [...prefix].map((c) => c.charCodeAt(0) >> 5).concat([0], [...prefix].map((c) => c.charCodeAt(0) & 31));
  if (polymod(expand.concat(data)) !== 1) return null;
  let acc = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const v of data.slice(0, -6)) {
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  if (bits >= 5 || (acc & ((1 << bits) - 1)) !== 0) return null;
  return { prefix, bytes };
}

/**
 * Why `address` can't be PayDay's fee address on `network`, or null if it can:
 * a base address (28-byte payment and stake credentials, key or script) or an
 * enterprise address (28-byte payment credential), on that network. Pointer,
 * reward and Byron addresses are refused.
 */
export function feeAddressProblem(address: string, network: "testnet" | "mainnet" = "testnet"): string | null {
  const want = network === "testnet" ? "addr_test" : "addr";
  const d = bech32Bytes(address.trim());
  if (!d) return "The fee address isn't a valid Cardano address.";
  if (d.prefix !== want) return `The fee address must be a ${network} payment address (${want}1…).`;
  const header = d.bytes[0] ?? -1;
  const kind = header >> 4;
  const net = header & 0x0f;
  if (net !== (network === "testnet" ? 0 : 1)) return `The fee address is for another network, not ${network}.`;
  if (kind >= 0 && kind <= 3) return d.bytes.length === 57 ? null : "The fee address has the wrong length: its key hashes must be 28 bytes each.";
  if (kind === 6 || kind === 7) return d.bytes.length === 29 ? null : "The fee address has the wrong length: its key hash must be 28 bytes.";
  if (kind === 4 || kind === 5) return "The fee address is a pointer address. Use a base or enterprise address.";
  return "The fee address isn't a payment address. Use a base or enterprise address (addr_test1…).";
}
