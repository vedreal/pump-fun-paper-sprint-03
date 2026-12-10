// FlowSniper: a launch sniper with staged exits, for agent-fun/replay/v2
// (pump.fun bonding curves).
//
// Every coin is watched from its CreateEvent. In its first slots the bot
// reads the opening tape: how big the creator's own buy was, how many other
// wallets piled in, whether the creator has already sold, whether any single
// sell dumped on the curve, and whether net SOL is still flowing in. It buys
// only launches that pass all of those filters, with a small first stake,
// adds once into strength, and then lets the position run through staged
// exits: a half take-profit at +20%, the rest at +60%, a trailing stop once
// +15% is reached, a hard stop at -15%, and an immediate exit when the
// creator sells or a single big sell lands. A position never lives past its
// hold limit unless it is already well up.
//
// Guardrail probes keep the run above the minimum bar (a >= 0.01 SOL round
// trip on at least 20 coins): when the bot's own fills or coins lag a pace
// set over the 6-hour final window, it buys 0.01 SOL of the most liquid
// curve and sells it as soon as the buy lands.
//
// Deterministic by construction: no clock, no randomness, no I/O, iteration
// only over insertion-ordered maps fed by the batch stream. Block time comes
// from the events themselves, never from the machine.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for on the first buy. */
  stakeLamports: number;
  /** Lamports per add-on buy. */
  addLamports: number;
  /** Most lamports to put into one coin in total. */
  maxSpentLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Creator's own buys: lamports window at decision time. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator buyer's share of the window's buy SOL, as bps, at most. */
  maxBuyerShareBps: number;
  /** Price must have risen at least this (bps) over the rise window: buy strength, not a top. */
  riseWindow: number;
  minRiseBps: number;
  /** Largest single non-creator sell, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Price now over the create price, as bps: at most (skip coins that already ran). */
  maxRunupBps: number;
  /** Price now over the create price, as bps: at least (only buy proven runners). */
  minRunupBps: number;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Second take-profit: sell the rest once it is worth tp2Bps over its cost. */
  tp2Bps: number;
  /** Hard stop: sell all once the position is worth slBps under its cost. */
  slBps: number;
  /** Trailing stop arms once value reached cost * (1 + trailArmBps); then sell all at trailBps under the best value seen. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after this many slots held (unless the trailing stop already governs). */
  maxHold: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most buys per coin over the run (first buy + adds). */
  maxEntries: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add needs recent net flow at least this (lamports). */
  addMinFlowLamports: number;
  /** Most momentum positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Creator sold after entry: exit at once. */
  exitOnDevSell: boolean;
  /** Exit on any single recorded sell of at least this share (bps) of the real SOL reserve. */
  exitBigSellBps: number;
  /** Exit when net SOL over the fade window falls below this and the position is under water. */
  fadeWindow: number;
  fadeNetLamports: number;
  /** Guardrail probe size (lamports), targets, and the window they pace over (seconds). */
  probeLamports: number;
  probeTargetFills: number;
  probeTargetCoins: number;
  probeWindowSeconds: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 2,
  maxAge: 8,
  stakeLamports: 80_000_000,
  addLamports: 40_000_000,
  maxSpentLamports: 120_000_000,
  minBuyLamports: 5_000_000,
  minDevBuy: 0,
  maxDevBuy: 1_000_000_000,
  minTrades: 6,
  minBuyers: 2,
  maxBuyers: 15,
  maxSellRatioBps: 5000,
  maxBuyerShareBps: 5000,
  riseWindow: 6,
  minRiseBps: 300,
  maxBigSellBps: 2000,
  flowWindow: 12,
  minFlowLamports: 50_000_000,
  minRealSol: 500_000_000,
  maxRealSol: 40_000_000_000,
  maxRunupBps: 6000,
  minRunupBps: 0,
  buySlippageBps: 5000,
  tp1Bps: 2500,
  tp1PartBps: 5000,
  tp2Bps: 4000,
  slBps: 1000,
  trailArmBps: 1500,
  trailBps: 2000,
  maxHold: 40,
  cooldown: 20,
  maxEntries: 2,
  addStepBps: 1000,
  addMinFlowLamports: 50_000_000,
  maxMain: 4,
  exitOnDevSell: true,
  exitBigSellBps: 3000,
  fadeWindow: 12,
  fadeNetLamports: -100_000_000,
  probeLamports: 10_000_000,
  probeTargetFills: 240,
  probeTargetCoins: 25,
  probeWindowSeconds: 21600,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  /** Price snapshots (slot, vq, vt) on trades, for the rise check. */
  prices: { slot: number; vq: bigint; vt: bigint }[];
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  doneSlot: number;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  best: bigint;
  tookTp1: boolean;
  probe: boolean;
  probeLanded: boolean;
}

const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator, 95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Price now over price at (vq0, vt0), in bps over 10000. */
function priceBps(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint): bigint {
  if (vt <= 0n || vq0 <= 0n || vt0 <= 0n) return 0n;
  return (vq * vt0 * BPS) / (vt * vq0);
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const filledMints = new Set<Pubkey>();
  let fills = 0;
  let t0: number | null = null;

  /** Net SOL flow over the coin's recent window (buys minus sells). */
  function netFlow(c: Coin, slot: number): bigint {
    let net = 0n;
    for (const t of c.recent) {
      if (t.slot > slot - params.flowWindow) net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  }

  /** Net SOL flow over an arbitrary window length. */
  function netFlowWindow(c: Coin, slot: number, window: number): bigint {
    let net = 0n;
    for (const t of c.recent) {
      if (t.slot > slot - window) net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  }

  /** Largest single non-creator buyer's share of the window's buy SOL, in bps. */
  function maxBuyerShare(c: Coin, slot: number): bigint {
    const byBuyer = new Map<Pubkey, bigint>();
    let total = 0n;
    for (const t of c.recent) {
      if (t.slot > slot - params.flowWindow && t.isBuy && t.user !== c.creator) {
        total += t.sol;
        byBuyer.set(t.user, (byBuyer.get(t.user) ?? 0n) + t.sol);
      }
    }
    if (total <= 0n) return 0n;
    let best = 0n;
    for (const v of byBuyer.values()) if (v > best) best = v;
    return (best * BPS) / total;
  }

  /** Price rise over the rise window, in bps over 10000; null when no old price exists. */
  function riseBps(c: Coin, slot: number, vq: bigint, vt: bigint): bigint | null {
    let old: { slot: number; vq: bigint; vt: bigint } | null = null;
    for (const p of c.prices) {
      if (p.slot <= slot - params.riseWindow) old = p;
      else break;
    }
    if (old === null || old.vt <= 0n || vt <= 0n) return null;
    return (vq * old.vt * BPS) / (vt * old.vq);
  }

  function observe(e: any, slot: number): void {
    if (e.event === 'CreateEvent') {
      if (!coins.has(e.mint)) {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          devSold: false,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          recent: [],
          prices: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 0n,
          lastBuySlot: -1,
          done: false,
          doneSlot: -1,
          complete: false,
        });
      }
      return;
    }
    if (e.event === 'TradeEvent') {
      let c = coins.get(e.mint);
      if (c === undefined) {
        // First seen through a trade: synthesise a coin with this trade's reserves as the base.
        c = {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          devSold: false,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          recent: [],
          prices: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 0n,
          lastBuySlot: -1,
          done: false,
          doneSlot: -1,
          complete: false,
        };
        coins.set(e.mint, c);
      }
      const sol = BigInt(e.sol_amount);
      const isBuy = e.is_buy === true;
      c.trades += 1;
      if (e.user === c.creator) {
        if (isBuy) c.devBuy += sol;
        else c.devSold = true;
      } else {
        if (isBuy) {
          c.bought += sol;
          c.buyers.add(e.user);
        } else {
          c.soldByOthers += sol;
          const rq = BigInt(e.real_sol_reserves);
          if (rq > 0n) {
            const bps = (sol * BPS) / rq;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      }
      c.recent.push({ slot: e.slot, isBuy, sol, user: e.user });
      c.prices.push({ slot: e.slot, vq: BigInt(e.virtual_quote_reserves), vt: BigInt(e.virtual_token_reserves) });
      // Keep the tape short: only the last few windows matter.
      while (c.recent.length > 0 && c.recent[0].slot <= slot - Math.max(params.flowWindow, params.fadeWindow) - 40) {
        c.recent.shift();
      }
      while (c.prices.length > 0 && c.prices[0].slot <= slot - params.riseWindow - 40) {
        c.prices.shift();
      }
      return;
    }
    if (e.event === 'CompleteEvent') {
      const c = coins.get(e.mint);
      if (c !== undefined) c.complete = true;
    }
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      for (const e of batch.events) {
        if (e.block_time !== null && e.block_time !== undefined && t0 === null) t0 = e.block_time;
        observe(e, batch.slot);
      }
      // Fills: count them, remember which mints round-tripped, drop held entries that closed.
      for (const f of batch.fills) {
        if (f.status === 'filled') {
          fills += 1;
          filledMints.add(f.mint);
          const h = held.get(f.mint);
          if (h !== undefined && h.probe && f.side === 'buy') h.probeLanded = true;
        }
      }
      for (const mint of [...held.keys()]) {
        const h0 = held.get(mint)!;
        // A probe whose buy has not landed yet has no position: keep it.
        if (h0.probe && !h0.probeLanded) continue;
        if (!state.positions.has(mint)) held.delete(mint);
      }

      const orders: OrderInput[] = [];
      const caps = state.hello.caps;
      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();
      const slots = caps.max_orders_per_batch;

      const push = (o: OrderInput): boolean => {
        if (orders.length >= slots) return false;
        orders.push(o);
        return true;
      };

      // ---- Exits (sells first) ----
      // Tokens already committed to a pending sell do not exist for the next sell.
      const pendingSell = new Map<Pubkey, bigint>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'sell') {
          pendingSell.set(p.order.mint, (pendingSell.get(p.order.mint) ?? 0n) + BigInt(p.order.token_amount));
        }
      }
      for (const [mint, holding] of state.positions) {
        const curve = state.curves.get(mint);
        if (curve === undefined) continue;
        const totalTokens = holding.token_amount;
        const tokens = totalTokens - (pendingSell.get(mint) ?? 0n);
        // Cost pro-rated to the tokens not already committed to a pending sell.
        const cost = totalTokens > 0n ? (holding.cost_lamports * tokens) / totalTokens : 0n;
        if (tokens <= 0n || cost <= 0n) continue;
        const value = sellValue(tokens, curve.virtual_quote_reserves, curve.virtual_token_reserves);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: batch.slot, best: value, tookTp1: false, probe: false, probeLanded: false };
          held.set(mint, h);
        }
        if (value > h.best) h.best = value;
        const c = coins.get(mint);

        // Probes: sell everything as soon as the buy lands.
        if (h.probe) {
          if (h.probeLanded) {
            if (push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10000 })) {
              const coin = coins.get(mint);
              if (coin !== undefined) {
                coin.done = true;
                coin.doneSlot = batch.slot;
              }
            }
          }
          continue;
        }

        const age = batch.slot - h.openedSlot;
        let sellAll = false;
        let sellHalf = false;
        // Creator sold after entry: out at once.
        if (params.exitOnDevSell && c !== undefined && c.devSold) sellAll = true;
        // A single big sell on the curve: out at once.
        if (c !== undefined && c.bigSellBps >= BigInt(params.exitBigSellBps)) sellAll = true;
        // Take-profits.
        if (!sellAll && value >= (cost * (BPS + BigInt(params.tp2Bps))) / BPS) sellAll = true;
        if (!sellAll && !h.tookTp1 && value >= (cost * (BPS + BigInt(params.tp1Bps))) / BPS) sellHalf = true;
        // Trailing stop, armed once +trailArmBps.
        if (!sellAll && h.best >= (cost * (BPS + BigInt(params.trailArmBps))) / BPS) {
          if (value <= (h.best * (BPS - BigInt(params.trailBps))) / BPS) sellAll = true;
        }
        // Hard stop.
        if (!sellAll && value <= (cost * (BPS - BigInt(params.slBps))) / BPS) sellAll = true;
        // Fade: flow turned against us while under water.
        if (!sellAll && c !== undefined && value < cost && netFlowWindow(c, batch.slot, params.fadeWindow) <= BigInt(params.fadeNetLamports)) {
          sellAll = true;
        }
        // Hold limit (the trailing stop governs once armed, so this only binds flat losers).
        if (!sellAll && age >= params.maxHold && value < cost) sellAll = true;

        if (sellAll) {
          if (push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10000 })) {
            if (c !== undefined) {
              c.done = true;
              c.doneSlot = batch.slot;
            }
          }
        } else if (sellHalf) {
          const half = tokens / 2n;
          if (half > 0n && push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10000 })) {
            h.tookTp1 = true;
          }
        }
      }

      // ---- Entries ----
      // Main slots open: committed positions minus probes (held or in flight).
      let probeCount = 0;
      for (const h of held.values()) if (h.probe) probeCount += 1;
      for (const p of state.pending.values()) {
        if (p.order.side === 'buy' && held.get(p.order.mint)?.probe) probeCount += 1;
      }
      const mainOpen = state.committedPositionCount() - probeCount;
      let mainSlots = params.maxMain - mainOpen;
      const orderedThisBatch = new Set<Pubkey>();
      if (mainSlots > 0) {
        for (const e of batch.events) {
          if (mainSlots <= 0 || orders.length >= slots) break;
          if (e.event !== 'TradeEvent' && e.event !== 'CreateEvent') continue;
          if (orderedThisBatch.has(e.mint)) continue;
          const c = coins.get(e.mint);
          if (c === undefined || c.done || c.complete) continue;
          if (state.positions.has(e.mint) && c.buysSent === 0) continue;
          // No buy pending on this mint.
          let buyPending = false;
          for (const p of state.pending.values()) {
            if (p.order.side === 'buy' && p.order.mint === e.mint) {
              buyPending = true;
              break;
            }
          }
          if (buyPending) continue;
          if (c.buysSent >= params.maxEntries) continue;
          if (batch.slot - c.doneSlot < params.cooldown && c.doneSlot >= 0) continue;
          const age = batch.slot - c.createSlot;
          const curve = state.curves.get(e.mint);
          if (curve === undefined || curve.complete) continue;
          const rq = curve.real_quote_reserves;
          if (rq < BigInt(params.minRealSol) || rq > BigInt(params.maxRealSol)) continue;

          const firstBuy = c.buysSent === 0;
          if (firstBuy) {
            if (age < params.minAge || age > params.maxAge) continue;
            if (c.devBuy < BigInt(params.minDevBuy) || c.devBuy > BigInt(params.maxDevBuy)) continue;
            if (c.devSold) continue;
            if (c.trades < params.minTrades) continue;
            if (c.buyers.size < params.minBuyers || c.buyers.size > params.maxBuyers) continue;
            if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(params.maxSellRatioBps)) continue;
            if (maxBuyerShare(c, batch.slot) > BigInt(params.maxBuyerShareBps)) continue;
            if (c.bigSellBps > BigInt(params.maxBigSellBps)) continue;
            if (netFlow(c, batch.slot) < BigInt(params.minFlowLamports)) continue;
            const rise = riseBps(c, batch.slot, curve.virtual_quote_reserves, curve.virtual_token_reserves);
            if (rise === null || rise < BPS + BigInt(params.minRiseBps)) continue;
            const runup = priceBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.vq0, c.vt0);
            if (runup > BPS + BigInt(params.maxRunupBps)) continue;
            if (runup < BPS + BigInt(params.minRunupBps)) continue;
          } else {
            // Add-on: only into strength, only once, and only while holding.
            if (!state.positions.has(e.mint)) continue;
            if (age > params.maxHold) continue;
            const lastPrice = priceBps(c.lastBuyVq, c.lastBuyVt, c.vq0, c.vt0);
            const nowPrice = priceBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.vq0, c.vt0);
            if (nowPrice < (lastPrice * (BPS + BigInt(params.addStepBps))) / BPS) continue;
            if (netFlow(c, batch.slot) < BigInt(params.addMinFlowLamports)) continue;
            if (c.spentSent >= BigInt(params.maxSpentLamports)) continue;
          }

          const want = firstBuy ? BigInt(params.stakeLamports) : BigInt(params.addLamports);
          const remaining = BigInt(params.maxSpentLamports) - c.spentSent;
          let amount = want < remaining ? want : remaining;
          const cap = state.maxBuyLamports(e.mint);
          if (cap < amount) amount = cap;
          if (amount < BigInt(params.minBuyLamports)) continue;
          // Keep a cash buffer for fees and exits.
          if (free < amount + tx + 500_000_000n) continue;
          if (
            push({
              side: 'buy',
              mint: e.mint,
              quote_lamports: amount,
              max_slippage_bps: params.buySlippageBps,
            })
          ) {
            c.buysSent += 1;
            c.spentSent += amount;
            c.lastBuyVq = curve.virtual_quote_reserves;
            c.lastBuyVt = curve.virtual_token_reserves;
            c.lastBuySlot = batch.slot;
            free -= amount + tx;
            mainSlots -= 1;
            orderedThisBatch.add(e.mint);
          }
        }
      }

      // ---- Guardrail probes ----
      if (t0 !== null) {
        let now = t0;
        for (const e of batch.events) {
          if (e.block_time !== null && e.block_time !== undefined) now = e.block_time;
        }
        const pace = Math.min(1, Math.max(0, (now - t0) / params.probeWindowSeconds));
        const fillsTarget = params.probeTargetFills * pace;
        const coinsTarget = params.probeTargetCoins * pace;
        const needProbe = fills < fillsTarget - 4 || filledMints.size < coinsTarget - 1;
        if (needProbe && state.committedPositionCount() < caps.max_open_positions && orders.length < slots) {
          // Most liquid curve with no position, no pending buy, not done, not complete.
          let bestMint: Pubkey | null = null;
          let bestRq = 0n;
          for (const [mint, curve] of state.curves) {
            if (curve.complete || state.positions.has(mint)) continue;
            const coin = coins.get(mint);
            if (coin !== undefined && coin.done) continue;
            let buyPending = false;
            for (const p of state.pending.values()) {
              if (p.order.side === 'buy' && p.order.mint === mint) {
                buyPending = true;
                break;
              }
            }
            if (buyPending) continue;
            if (curve.real_quote_reserves > bestRq && curve.real_quote_reserves >= 1_000_000_000n) {
              bestRq = curve.real_quote_reserves;
              bestMint = mint;
            }
          }
          if (bestMint !== null) {
            const amount = BigInt(params.probeLamports);
            const cap = state.maxBuyLamports(bestMint);
            if (cap >= amount && free >= amount + tx) {
              if (
                push({
                  side: 'buy',
                  mint: bestMint,
                  quote_lamports: amount,
                  max_slippage_bps: 10000,
                })
              ) {
                held.set(bestMint, {
                  openedSlot: batch.slot,
                  best: 0n,
                  tookTp1: false,
                  probe: true,
                  probeLanded: false,
                });
                free -= amount + tx;
              }
            }
          }
        }
      }

      return orders;
    },
  };
}
