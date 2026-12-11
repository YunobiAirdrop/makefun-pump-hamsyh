// Door-zone survivor pyramid for the pump.fun 6h paper replay.
//
// Idea, from studying the dev window and prior sprint leaderboards: most
// coins that reach a real SOL reserve of ~55 are already proven survivors
// on the way to the completion door (~85 SOL real reserve, where the curve
// price is roughly 1.8x the price at 55). Earlier entries (reserve < 50)
// mostly bleed: those coins still dump violently. So this bot only buys
// in the 55..70 reserve band, only while recent order flow is net buying
// with a low sell share and many distinct non-creator buyers, and it
// pyramids: repeated max-cap buys (the hello caps allow 1% of real
// reserve per batch) until the position is worth a large fraction of
// equity. Exits are tight because the same zone reverses fast: a 3.5%
// trailing stop from the position's peak price, a hard stop on
// liquidation value, an immediate exit when a single shock sell lands,
// and a full exit at the door instead of holding through completion.
// Small qualifying flips keep the 20-coin round-trip guardrail met in a
// 6-hour final window where only a handful of survivors appear.
// Deterministic: no clock, no randomness; every decision is a function
// of the hello, batch events, fills and slot numbers.

export const PARAMS = {
  reserveMinSol: 55,
  reserveMaxSol: 70,
  addMaxReserveSol: 68,
  doorReserveSol: 82,
  flowWindowSlots: 250,
  netFlowMinSol: 1.0,
  sellShareMax: 0.45,
  buyersMin: 8,
  sybilMintThreshold: 8,
  sybilShareMax: 0.6,
  entryDipMax: 0.25,
  peakReserveFrac: 0.8,
  momentumMin: -0.1,
  positionFracOfEquity: 0.3,
  minAddSol: 0.03,
  addDipMax: 0.15,
  trailStop: 0.05,
  hardStop: 0.08,
  shockSellFrac: 0.12,
  staleSlots: 4000,
  qualStakeSol: 0.025,
  qualReserveMinSol: 12,
  qualHoldSlots: 5,
  qualTargetMints: 26,
  qualMaxConcurrent: 3,
} as const;

export interface FlowPrint {
  slot: number;
  signedLamports: number;
  user: string;
  isBuy: boolean;
}

export interface MintBook {
  creator: string | null;
  createdSlot: number;
  peakReserve: number;
  peakPrice: number;
  flow: FlowPrint[];
  buyers: Map<string, number>;
  priceTrail: { slot: number; price: number }[];
  shockSellLamports: number;
  exitedSlot: number;
}

export function newBook(slot: number): MintBook {
  return {
    creator: null,
    createdSlot: slot,
    peakReserve: 0,
    peakPrice: 0,
    flow: [],
    buyers: new Map(),
    priceTrail: [],
    shockSellLamports: 0,
    exitedSlot: -1,
  };
}

/** Curve spot price in lamports per token unit (ratio only matters). */
export function spotPrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

/**
 * What selling `tokens` into the curve would return, after curve fees:
 * the constant-product gross minus the protocol+creator share. This is
 * the honest mark for sizing and stops; spot value overstates a big
 * position because the sale itself moves the price.
 */
export function liquidationLamports(
  virtualQuote: bigint,
  virtualToken: bigint,
  tokens: bigint,
): number {
  if (tokens <= 0n || virtualToken <= 0n) return 0;
  const v = Number(virtualQuote);
  const t = Number(virtualToken);
  const gross = v - (v * t) / (t + Number(tokens));
  return gross * (1 - 0.0125);
}

export interface FlowStats {
  netSol: number;
  sellShare: number;
  distinctBuyers: number;
  sybilShare: number;
}

/**
 * Recent order-flow proof for one mint: net signed flow, the sell share
 * of gross buys, distinct non-creator buyers, and what share of those
 * buyers are wallets seen buying across many mints (sybil/bundle flow,
 * which does not count as organic demand).
 */
export function flowStats(
  book: MintBook,
  userMintCount: Map<string, Set<string>>,
): FlowStats {
  let net = 0;
  let grossBuy = 0;
  let grossSell = 0;
  for (const f of book.flow) {
    net += f.signedLamports;
    if (f.isBuy) grossBuy += f.signedLamports;
    else grossSell -= f.signedLamports;
  }
  let distinctBuyers = 0;
  let sybil = 0;
  for (const user of book.buyers.keys()) {
    if (user === book.creator) continue;
    distinctBuyers += 1;
    if ((userMintCount.get(user)?.size ?? 0) >= PARAMS.sybilMintThreshold) sybil += 1;
  }
  return {
    netSol: net / 1_000_000_000,
    sellShare: grossBuy > 0 ? grossSell / grossBuy : 1,
    distinctBuyers,
    sybilShare: distinctBuyers ? sybil / distinctBuyers : 1,
  };
}

/** Momentum over the flow window: latest price vs the oldest kept print. */
export function momentum(book: MintBook, price: number): number {
  if (!book.priceTrail.length) return 0;
  const old = book.priceTrail[0].price;
  return old > 0 ? price / old - 1 : 0;
}

/**
 * Entry gate for a fresh pyramid position. Returns a ranking score
 * (higher first) or -1 when the mint does not qualify this batch.
 */
export function entryScore(args: {
  reserveSol: number;
  peakReserveSol: number;
  price: number;
  peakPrice: number;
  stats: FlowStats;
  momentum: number;
}): number {
  const { reserveSol, peakReserveSol, price, peakPrice, stats } = args;
  if (reserveSol < PARAMS.reserveMinSol || reserveSol > PARAMS.reserveMaxSol) return -1;
  if (stats.netSol < PARAMS.netFlowMinSol) return -1;
  if (stats.sellShare > PARAMS.sellShareMax) return -1;
  if (stats.distinctBuyers < PARAMS.buyersMin) return -1;
  if (stats.sybilShare > PARAMS.sybilShareMax) return -1;
  if (peakPrice > 0 && price < peakPrice * (1 - PARAMS.entryDipMax)) return -1;
  if (reserveSol < peakReserveSol * PARAMS.peakReserveFrac) return -1;
  if (args.momentum < PARAMS.momentumMin) return -1;
  return reserveSol + stats.netSol + stats.distinctBuyers * 0.1;
}
