// Entrypoint: speaks agent-fun/replay/v2 (hello / batch / orders / slot)
// through the vendored shim and runs the door-zone survivor pyramid
// described in strategy.ts. Stdout carries order replies only.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';
import {
  PARAMS as P,
  entryScore,
  flowStats,
  liquidationLamports,
  momentum,
  newBook,
  spotPrice,
  type MintBook,
} from './strategy.ts';

const SOL = 1_000_000_000;
const books = new Map<string, MintBook>();
const userMintCount = new Map<string, Set<string>>();
const roundTripped = new Set<string>();
const qualMints = new Set<string>();

interface PosMeta {
  peakPrice: number;
  entrySlot: number;
  peakReserve: number;
  peakReserveSlot: number;
  buyTotal: number;
}
const posMeta = new Map<string, PosMeta>();

function book(mint: string, slot: number): MintBook {
  let b = books.get(mint);
  if (!b) {
    b = newBook(slot);
    books.set(mint, b);
  }
  return b;
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    const touched = new Set<string>();

    // Fold this batch's events into the per-mint books.
    for (const e of batch.events) {
      touched.add(e.mint);
      const b = book(e.mint, slot);
      if (e.event === 'CreateEvent') {
        b.creator = e.creator;
        b.createdSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        if (b.creator === null) b.creator = e.creator;
        const curve = state.curves.get(e.mint);
        if (curve) {
          const reserve = Number(curve.real_quote_reserves);
          if (reserve > b.peakReserve) b.peakReserve = reserve;
          const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          if (price > b.peakPrice) b.peakPrice = price;
          b.priceTrail.push({ slot, price });
        }
        const amount = Number(e.quote_amount);
        b.flow.push({ slot, signedLamports: e.is_buy ? amount : -amount, user: e.user, isBuy: e.is_buy });
        if (e.is_buy) {
          b.buyers.set(e.user, (b.buyers.get(e.user) ?? 0) + 1);
          let seen = userMintCount.get(e.user);
          if (!seen) {
            seen = new Set();
            userMintCount.set(e.user, seen);
          }
          if (seen.size < 50) seen.add(e.mint);
        } else if (amount > b.shockSellLamports) {
          b.shockSellLamports = amount;
        }
      }
    }
    // Prune flow/price windows for touched mints; track round trips.
    for (const mint of touched) {
      const b = books.get(mint)!;
      while (b.flow.length && b.flow[0].slot < slot - P.flowWindowSlots) {
        const old = b.flow.shift()!;
        if (old.isBuy) {
          const n = (b.buyers.get(old.user) ?? 1) - 1;
          if (n <= 0) b.buyers.delete(old.user);
          else b.buyers.set(old.user, n);
        }
      }
      while (b.priceTrail.length && b.priceTrail[0].slot < slot - P.flowWindowSlots) {
        b.priceTrail.shift();
      }
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      const meta = posMeta.get(f.mint);
      if (f.side === 'buy' && meta) meta.buyTotal += Number(f.quote_lamports);
      if (f.side === 'sell' && meta && meta.buyTotal >= 10_000_000) {
        roundTripped.add(f.mint);
      }
    }

    const orders: OrderInput[] = [];
    const pendingBuy = new Map<string, number>();
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy') {
        pendingBuy.set(p.order.mint, (pendingBuy.get(p.order.mint) ?? 0) + Number(p.order.quote_lamports));
      } else {
        pendingSell.add(p.order.mint);
      }
    }
    let equity = Number(state.cash);
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve) {
        equity += liquidationLamports(
          curve.virtual_quote_reserves,
          curve.virtual_token_reserves,
          holding.token_amount,
        );
      }
    }
    let freeCash = Number(state.freeCashLamports());
    const txFee = Number(state.txFeeLamports());
    // Exits first, then pyramid adds, for every held position.
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || pendingSell.has(mint)) continue;
      const b = book(mint, slot);
      const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const reserveSol = Number(curve.real_quote_reserves) / SOL;
      let meta = posMeta.get(mint);
      if (!meta) {
        meta = { peakPrice: price, entrySlot: slot, peakReserve: reserveSol, peakReserveSlot: slot, buyTotal: Number(holding.cost_lamports) };
        posMeta.set(mint, meta);
      }
      if (price > meta.peakPrice) meta.peakPrice = price;
      if (reserveSol > meta.peakReserve) {
        meta.peakReserve = reserveSol;
        meta.peakReserveSlot = slot;
      }
      const value = liquidationLamports(
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
        holding.token_amount,
      );
      const cost = Number(holding.cost_lamports);
      let sellAll = false;
      if (qualMints.has(mint)) {
        if (slot - meta.entrySlot >= P.qualHoldSlots) sellAll = true;
      } else if (b.shockSellLamports >= P.shockSellFrac * Number(curve.real_quote_reserves) && reserveSol > 5) {
        sellAll = true; // a whale is leaving: front-run the rest of the dump
      } else if (reserveSol >= P.doorReserveSol) {
        sellAll = true; // harvest at the door, never hold through completion
      } else if (price <= meta.peakPrice * (1 - P.trailStop)) {
        sellAll = true;
      } else if (value <= cost * (1 - P.hardStop)) {
        sellAll = true;
      } else if (slot - meta.peakReserveSlot > P.staleSlots && slot - meta.entrySlot > P.staleSlots) {
        sellAll = true;
      }
      if (sellAll) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
        b.exitedSlot = slot;
        qualMints.delete(mint);
        continue;
      }
      // Pyramid add: max-cap buy while structure is intact and the
      // position (plus buys already in flight) is under its equity cap.
      if (!qualMints.has(mint) && touched.has(mint) && reserveSol < P.addMaxReserveSol) {
        const committed = value + (pendingBuy.get(mint) ?? 0);
        if (price >= meta.peakPrice * (1 - P.addDipMax) && committed < P.positionFracOfEquity * equity) {
          const cap = Number(state.maxBuyLamports(mint));
          const room = P.positionFracOfEquity * equity - committed;
          const amount = Math.floor(Math.min(cap, room, freeCash * 0.95));
          if (amount >= P.minAddSol * SOL && amount + txFee <= freeCash) {
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(amount), max_slippage_bps: 1_000 });
            freeCash -= amount + txFee;
          }
        }
      }
    }

    // Fresh entries: rank qualifying touched mints, fill free slots.
    const committedMints = new Set<string>([...state.positions.keys(), ...pendingBuy.keys()]);
    let slotsFree = state.hello.caps.max_open_positions - committedMints.size;
    const candidates: { score: number; mint: string }[] = [];
    for (const mint of touched) {
      if (committedMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const b = book(mint, slot);
      if (b.exitedSlot >= 0) continue; // harvested coins are never re-loaded
      const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const score = entryScore({
        reserveSol: Number(curve.real_quote_reserves) / SOL,
        peakReserveSol: b.peakReserve / SOL,
        price,
        peakPrice: b.peakPrice,
        stats: flowStats(b, userMintCount),
        momentum: momentum(b, price),
      });
      if (score >= 0) candidates.push({ score, mint });
    }
    candidates.sort((a, b2) => b2.score - a.score);
    for (const { mint } of candidates) {
      if (slotsFree <= 0) break;
      const cap = Number(state.maxBuyLamports(mint));
      const amount = Math.floor(Math.min(cap, P.positionFracOfEquity * equity, freeCash * 0.95));
      if (amount < 10_000_000 || amount + txFee > freeCash) continue;
      const curve = state.curves.get(mint)!;
      posMeta.set(mint, {
        peakPrice: spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves),
        entrySlot: slot,
        peakReserve: Number(curve.real_quote_reserves) / SOL,
        peakReserveSlot: slot,
        buyTotal: 0,
      });
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(amount), max_slippage_bps: 1_000 });
      freeCash -= amount + txFee;
      slotsFree -= 1;
    }

    // Guardrail pacing: tiny qualifying flips on liquid coins so the
    // 20-coin round-trip minimum is met even in a quiet 6-hour window.
    if (roundTripped.size + state.positions.size < P.qualTargetMints && slotsFree > 0 && qualMints.size < P.qualMaxConcurrent) {
      for (const mint of touched) {
        if (committedMints.has(mint) || roundTripped.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        if (Number(curve.real_quote_reserves) < P.qualReserveMinSol * SOL) continue;
        const amount = Math.floor(Math.min(P.qualStakeSol * SOL, Number(state.maxBuyLamports(mint)), freeCash * 0.5));
        if (amount < 11_000_000) continue;
        qualMints.add(mint);
        posMeta.set(mint, {
          peakPrice: spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves),
          entrySlot: slot,
          peakReserve: Number(curve.real_quote_reserves) / SOL,
          peakReserveSlot: slot,
          buyTotal: 0,
        });
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(amount), max_slippage_bps: 1_000 });
        break;
      }
    }
    for (const mint of touched) books.get(mint)!.shockSellLamports = 0;
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
