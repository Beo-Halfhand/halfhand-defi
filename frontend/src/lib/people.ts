// Friendly names for wallet addresses. Names aren't stored in the contract;
// this browser remembers the names you type.

const KEY = "payday.names";
const read = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};

export const nameFor = (address: string): string | null => read()[address] ?? null;

export function rememberName(address: string, name: string) {
  const all = read();
  all[address] = name.trim();
  localStorage.setItem(KEY, JSON.stringify(all));
}

export const shortAddress = (a: string) => (a.length > 20 ? `${a.slice(0, 12)}…${a.slice(-4)}` : a);

export const displayName = (address: string, given?: string | null) =>
  given || nameFor(address) || `Wallet ${shortAddress(address)}`;

/** "addr_test1…abcd": how a wallet shows in the public payment history. */
export const publicWallet = (a: string) => (a.length > 16 ? `${a.slice(0, 10)}…${a.slice(-4)}` : a);

// Approver addresses as entered at setup. The contract keeps only each one's
// signing key; this browser remembers the full address to show it again.
const APPROVERS = "payday.approverAddresses";
export function knownApproverAddresses(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(APPROVERS) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function rememberApproverAddresses(addresses: string[]) {
  const all = [...new Set([...knownApproverAddresses(), ...addresses.map((a) => a.trim()).filter(Boolean)])];
  localStorage.setItem(APPROVERS, JSON.stringify(all));
}
