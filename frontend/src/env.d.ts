/// <reference types="vite/client" />
declare const __CHAIN_SOURCE__: "demeter" | "devnet" | "none";
/** Set only in a devnet build (the bot walk-through): the devnet's slot clock and magic. */
declare const __PAYDAY_DEVNET__: { systemStart: number; slotLengthMs: number; epochLength: number; magic: number } | null;
declare const __USDCX_UNIT__: string;
declare const __DOLLAR_IS_TEST__: boolean;
/** Moneta's USDM (tUSDM on Preprod), from deployments/preprod.usdm.json; null when off or on a devnet. */
declare const __USDM__: { unit: string; decimals: number; ticker: string } | null;
/** "Take money out" is shown (PAYDAY_TAKE_OUT=on); off unless the build says so. */
declare const __PAYDAY_TAKE_OUT__: boolean;
declare const __PAYDAY_RECORD__: import("payday-off-chain").LaunchRecord | null;
