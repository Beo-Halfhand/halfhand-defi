// How long a payment this app builds stays valid: the off-chain default,
// 10 minutes, on Preprod. A bound must also stay inside the time the node can
// place ahead of its newest block (its horizon, about 3k/f slots): 36 hours on
// Preprod and mainnet, but 5 minutes on the default Yaci devnet (k = 100,
// f = 1), where a 10-minute bound is refused with TimeTranslationPastHorizon
// (ledger CollectErrors, devnet 12-12). A devnet build keeps 2 minutes.
import { UPPER_MS } from "payday-off-chain";

export const DEVNET_WINDOW_MS = 120_000;

export const windowFor = (devnet: boolean) => (devnet ? DEVNET_WINDOW_MS : UPPER_MS);

/** The window every payment from this build carries (lib/payday.ts), and what the plan and the watch count with. */
export const TX_WINDOW_MS = windowFor(__PAYDAY_DEVNET__ !== null);
