import { BUILTIN_FACTS, FEATURES } from "./types.js";
import type {
  CompiledRuleset,
  Condition,
  FactValue,
  Facts,
  IsoTimestamp,
  NightEvent,
  SessionState,
} from "./types.js";

const BUILTIN_SET: ReadonlySet<string> = new Set(BUILTIN_FACTS);
const FEATURE_SET: ReadonlySet<string> = new Set(FEATURES);
const OUT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "TRANSFER",
  "MFS_CASHOUT",
  "CARD_TXN",
  "BILL_PAY",
]);

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Returns Dhaka clock hour bucket, e.g. "2026-12-10T23". */
export function dhakaHourKey(ts: IsoTimestamp): string {
  const shifted = new Date(Date.parse(ts) + DHAKA_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  const hour = String(shifted.getUTCHours()).padStart(2, "0");
  return `${year}-${month}-${day}T${hour}`;
}

function dhakaHour(ts: IsoTimestamp): number {
  const shifted = new Date(Date.parse(ts) + DHAKA_OFFSET_MS);
  return shifted.getUTCHours();
}

function dhakaMidnightUtcMs(ts: IsoTimestamp): number {
  const shifted = new Date(Date.parse(ts) + DHAKA_OFFSET_MS);
  return Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
}

function dateMidnightUtcMs(dateStr: string): number {
  const parts = dateStr.split("-").map(Number);
  return Date.UTC(parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 1);
}

function collectConditionFacts(cond: Condition, out: Set<string>): void {
  if ("all" in cond) {
    for (const c of cond.all) collectConditionFacts(c, out);
  } else if ("any" in cond) {
    for (const c of cond.any) collectConditionFacts(c, out);
  } else if ("not" in cond) {
    collectConditionFacts(cond.not, out);
  } else if (BUILTIN_SET.has(cond.fact) || FEATURE_SET.has(cond.fact)) {
    out.add(cond.fact);
  }
}

/** Collects built-in facts and f.* features read by enabled rules. */
export function collectResponseFactNames(ruleset: CompiledRuleset): string[] {
  const names = new Set<string>();
  for (const rule of ruleset.rules) {
    collectConditionFacts(rule.when, names);
  }
  return Array.from(names);
}

function isMoneyOut(type: string): boolean {
  return OUT_EVENT_TYPES.has(type);
}

function readEventField(event: NightEvent, path: string): FactValue {
  const parts = path.split(".");
  let current: unknown = event;
  for (const part of parts) {
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current)
    ) {
      return null;
    }
    if (!Object.hasOwn(current, part)) return null;
    current = (current as Record<string, unknown>)[part];
  }
  if (
    typeof current === "string" ||
    typeof current === "number" ||
    typeof current === "boolean"
  ) {
    return current;
  }
  return null;
}

export class FactComputer {
  private readonly cache = new Map<string, FactValue>();
  private readonly nowMs: number;

  constructor(
    private readonly session: SessionState,
    private readonly event: NightEvent,
  ) {
    this.nowMs = Date.parse(event.ts);
  }

  get(name: string): FactValue {
    if (this.cache.has(name)) {
      return this.cache.get(name) ?? null;
    }
    const value = this.compute(name);
    this.cache.set(name, value);
    return value;
  }

  computeFacts(names: Iterable<string>): Facts {
    const result: Facts = {};
    for (const name of names) {
      result[name] = this.get(name);
    }
    return result;
  }

  private compute(name: string): FactValue {
    if (name.startsWith("event.")) {
      return readEventField(this.event, name.slice(6));
    }
    if (BUILTIN_SET.has(name)) {
      return this.computeBuiltin(name);
    }
    if (FEATURE_SET.has(name)) {
      return this.computeFeature(name);
    }
    return null;
  }

  private computeBuiltin(name: string): FactValue {
    const ev = this.event as Record<string, unknown>;

    switch (name) {
      case "account.balance": {
        if (!isMoneyOut(this.event.type) || typeof ev.account_id !== "string")
          return null;
        const acc = this.session.accounts.get(ev.account_id);
        return acc ? acc.balance - acc.heldAmount : null;
      }
      case "txn.hour": {
        if (!isMoneyOut(this.event.type)) return null;
        return dhakaHour(this.event.ts);
      }
      case "txn.geo_is_home": {
        if (!isMoneyOut(this.event.type) || typeof ev.geo !== "string")
          return null;
        const cust = ev.customer as Record<string, unknown> | undefined;
        if (!cust || typeof cust.home_geo !== "string") return null;
        return ev.geo === cust.home_geo;
      }
      case "txn.amount_pct_of_monthly_avg": {
        if (!isMoneyOut(this.event.type) || typeof ev.amount !== "number")
          return null;
        const cust = ev.customer as Record<string, unknown> | undefined;
        if (!cust || typeof cust.avg_monthly_out !== "number") return null;
        return Math.floor(
          (ev.amount * 100) / Math.max(1, cust.avg_monthly_out),
        );
      }
      case "counterparty.is_new": {
        if (this.event.type !== "TRANSFER") return null;
        return this.event.counterparty.first_seen === null;
      }
      case "counterparty.first_seen_days": {
        if (this.event.type !== "TRANSFER") return null;
        const fs = this.event.counterparty.first_seen;
        if (fs === null) return null;
        return Math.round(
          (dhakaMidnightUtcMs(this.event.ts) - dateMidnightUtcMs(fs)) / DAY_MS,
        );
      }
      case "counterparty.confirmed_fraud": {
        if (this.event.type !== "TRANSFER") return null;
        return this.session.confirmedFraudPayees.has(
          this.event.counterparty.account_id,
        );
      }
      case "counterparty.mins_since_beneficiary_add": {
        if (this.event.type !== "TRANSFER") return null;
        const custId = this.event.customer.id;
        const cpId = this.event.counterparty.account_id;
        let latestMs: number | null = null;
        for (const item of this.session.history) {
          if (
            item.event.type === "BENEFICIARY_ADD" &&
            item.event.customer.id === custId &&
            item.event.beneficiary.account_id === cpId
          ) {
            latestMs = Date.parse(item.ts);
          }
        }
        return latestMs === null
          ? null
          : Math.floor((this.nowMs - latestMs) / 60_000);
      }
      default:
        return null;
    }
  }

  private inWindow(ts: string, windowMinutes: number): boolean {
    const t = Date.parse(ts);
    return t >= this.nowMs - windowMinutes * 60_000 && t <= this.nowMs;
  }

  private currentAccountId(): string | null {
    const v = (this.event as Record<string, unknown>).account_id;
    return typeof v === "string" ? v : null;
  }

  private currentCustomerId(): string | null {
    const c = (this.event as Record<string, unknown>).customer as
      | Record<string, unknown>
      | undefined;
    return c && typeof c.id === "string" ? c.id : null;
  }

  private currentDeviceId(): string | null {
    const v = (this.event as Record<string, unknown>).device_id;
    return typeof v === "string" ? v : null;
  }

  private currentCardId(): string | null {
    const v = (this.event as Record<string, unknown>).card_id;
    return typeof v === "string" ? v : null;
  }

  private currentCounterpartyId(): string | null {
    const cp = (this.event as Record<string, unknown>).counterparty as
      | Record<string, unknown>
      | undefined;
    return cp && typeof cp.account_id === "string" ? cp.account_id : null;
  }

  private computeFeature(name: string): FactValue {
    const history = this.session.history;

    if (name === "f.agents_90m") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      const agents = new Set<unknown>();
      for (const h of history) {
        if (
          h.event.type === "MFS_CASHOUT" &&
          h.event.account_id === accId &&
          this.inWindow(h.ts, 90)
        ) {
          agents.add(h.event.agent_id);
        }
      }
      if (
        this.event.type === "MFS_CASHOUT" &&
        this.event.account_id === accId
      ) {
        agents.add(this.event.agent_id);
      }
      return agents.size;
    }

    if (name === "f.bills_20m") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      let count = 0;
      for (const h of history) {
        if (
          h.event.type === "BILL_PAY" &&
          h.event.account_id === accId &&
          this.inWindow(h.ts, 20)
        ) {
          count += 1;
        }
      }
      return count;
    }

    const cardCountWindows: Record<string, number> = {
      "f.card_cnt_5m": 5,
      "f.card_count_10m": 10,
      "f.card_txn_15m": 15,
      "f.card_30m": 30,
    };
    if (name in cardCountWindows) {
      const cardId = this.currentCardId();
      if (!cardId) return null;
      const w = cardCountWindows[name]!;
      let count = 0;
      for (const h of history) {
        if (
          h.event.type === "CARD_TXN" &&
          h.event.card_id === cardId &&
          this.inWindow(h.ts, w)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (name === "f.card_max_120m" || name === "f.card_max_30m") {
      const cardId = this.currentCardId();
      if (!cardId) return null;
      const w = name === "f.card_max_120m" ? 120 : 30;
      let maxVal: number | null = null;
      for (const h of history) {
        if (
          h.event.type === "CARD_TXN" &&
          h.event.card_id === cardId &&
          this.inWindow(h.ts, w)
        ) {
          if (maxVal === null || h.event.amount > maxVal)
            maxVal = h.event.amount;
        }
      }
      if (
        name === "f.card_max_120m" &&
        this.event.type === "CARD_TXN" &&
        this.event.card_id === cardId
      ) {
        if (maxVal === null || this.event.amount > maxVal)
          maxVal = this.event.amount;
      }
      return maxVal;
    }

    if (name === "f.cash_count_60m") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      let count = 0;
      for (const h of history) {
        if (
          h.event.type === "MFS_CASHOUT" &&
          h.event.customer.id === custId &&
          this.inWindow(h.ts, 60)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (name === "f.cash_max_45m") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      let maxVal: number | null = null;
      for (const h of history) {
        if (
          h.event.type === "MFS_CASHOUT" &&
          h.event.account_id === accId &&
          this.inWindow(h.ts, 45)
        ) {
          if (maxVal === null || h.event.amount > maxVal)
            maxVal = h.event.amount;
        }
      }
      return maxVal;
    }

    if (name === "f.cashouts_10m") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      let count = 0;
      for (const h of history) {
        if (
          h.event.type === "MFS_CASHOUT" &&
          h.event.account_id === accId &&
          this.inWindow(h.ts, 10)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (
      name === "f.cp_senders_30m" ||
      name === "f.payers_60m" ||
      name === "f.senders_15m" ||
      name === "f.senders_to_cp_60m"
    ) {
      const cpId = this.currentCounterpartyId();
      if (!cpId) return null;
      const w =
        name === "f.senders_15m" ? 15 : name === "f.cp_senders_30m" ? 30 : 60;
      const includeCurrent = name !== "f.payers_60m";
      const senders = new Set<string>();
      for (const h of history) {
        if (
          h.event.type === "TRANSFER" &&
          h.event.counterparty.account_id === cpId &&
          this.inWindow(h.ts, w)
        ) {
          senders.add(h.event.account_id);
        }
      }
      if (
        includeCurrent &&
        this.event.type === "TRANSFER" &&
        this.event.counterparty.account_id === cpId
      ) {
        senders.add(this.event.account_id);
      }
      return senders.size;
    }

    if (name === "f.cust_amt_60m") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      let sum = 0;
      for (const h of history) {
        if (
          (h.event.type === "TRANSFER" || h.event.type === "LOGIN") &&
          h.event.customer.id === custId &&
          this.inWindow(h.ts, 60)
        ) {
          const amt = (h.event as Record<string, unknown>).amount;
          if (typeof amt === "number") sum += amt;
        }
      }
      return sum;
    }

    if (name === "f.dev_big_60m") {
      const devId = this.currentDeviceId();
      if (!devId) return null;
      let count = 0;
      for (const h of history) {
        if (
          (h.event.type === "TRANSFER" || h.event.type === "MFS_CASHOUT") &&
          h.event.device_id === devId &&
          h.event.amount >= 10000 &&
          this.inWindow(h.ts, 60)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (name === "f.dev_fail_30m") {
      const devId = this.currentDeviceId();
      if (!devId) return null;
      let count = 0;
      for (const h of history) {
        if (
          h.event.type === "LOGIN" &&
          h.event.device_id === devId &&
          h.event.success === false &&
          this.inWindow(h.ts, 30)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (name === "f.dev_people_60m") {
      const devId = this.currentDeviceId();
      if (!devId) return null;
      const people = new Set<string>();
      for (const h of history) {
        if (
          (h.event.type === "LOGIN" || h.event.type === "TRANSFER") &&
          h.event.device_id === devId &&
          this.inWindow(h.ts, 60)
        ) {
          people.add(h.event.customer.id);
        }
      }
      return people.size;
    }

    if (name === "f.devices_60m") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      const devs = new Set<string>();
      for (const h of history) {
        if (
          h.event.type === "LOGIN" &&
          h.event.customer.id === custId &&
          this.inWindow(h.ts, 60)
        ) {
          devs.add(h.event.device_id);
        }
      }
      return devs.size;
    }

    const failedWindows: Record<string, number> = {
      "f.failed_logins_20m": 20,
      "f.failed_25m": 25,
      "f.failed_logins_30m": 30,
      "f.failed_logins_45m": 45,
      "f.failed_logins_60m": 60,
    };
    if (name in failedWindows) {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      const w = failedWindows[name]!;
      let count = 0;
      for (const h of history) {
        if (
          h.event.type === "LOGIN" &&
          h.event.customer.id === custId &&
          h.event.success === false &&
          this.inWindow(h.ts, w)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (name === "f.last_memo") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const ev = history[i]!.event;
        if (ev.type === "TRANSFER" && ev.account_id === accId) {
          return typeof ev.memo === "string" ? ev.memo : null;
        }
      }
      return null;
    }

    if (name === "f.last_out_memo") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const ev = history[i]!.event;
        if (
          (ev.type === "TRANSFER" || ev.type === "MFS_CASHOUT") &&
          ev.account_id === accId
        ) {
          return typeof ev.memo === "string" ? ev.memo : null;
        }
      }
      return null;
    }

    if (name === "f.last_reset_method") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const ev = history[i]!.event;
        if (ev.type === "PASSWORD_RESET" && ev.customer.id === custId) {
          return typeof ev.method === "string" ? ev.method : null;
        }
      }
      return null;
    }

    if (name === "f.mins_since_device_change") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const h = history[i]!;
        if (
          h.event.type === "DEVICE_CHANGE" &&
          h.event.customer.id === custId
        ) {
          return Math.floor((this.nowMs - Date.parse(h.ts)) / 60_000);
        }
      }
      return null;
    }

    if (name === "f.mins_since_fail") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const h = history[i]!;
        if (
          h.event.type === "LOGIN" &&
          h.event.customer.id === custId &&
          h.event.success === false
        ) {
          return Math.floor((this.nowMs - Date.parse(h.ts)) / 60_000);
        }
      }
      return null;
    }

    if (name === "f.mins_since_login") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const h = history[i]!;
        if (
          h.event.type === "LOGIN" &&
          h.event.customer.id === custId &&
          h.event.success === true
        ) {
          return Math.floor((this.nowMs - Date.parse(h.ts)) / 60_000);
        }
      }
      return null;
    }

    if (name === "f.mins_since_out") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const h = history[i]!;
        if (
          isMoneyOut(h.event.type) &&
          (h.event as Record<string, unknown>).account_id === accId
        ) {
          return Math.floor((this.nowMs - Date.parse(h.ts)) / 60_000);
        }
      }
      return null;
    }

    if (name === "f.mins_since_reset") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const h = history[i]!;
        if (
          h.event.type === "PASSWORD_RESET" &&
          h.event.customer.id === custId
        ) {
          return Math.floor((this.nowMs - Date.parse(h.ts)) / 60_000);
        }
      }
      return null;
    }

    if (name === "f.mins_since_sim_swap") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const h = history[i]!;
        if (h.event.type === "SIM_SWAP" && h.event.customer.id === custId) {
          return Math.floor((this.nowMs - Date.parse(h.ts)) / 60_000);
        }
      }
      return null;
    }

    if (name === "f.new_device") {
      const custId = this.currentCustomerId();
      if (!custId) return null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const ev = history[i]!.event;
        if (ev.type === "DEVICE_CHANGE" && ev.customer.id === custId) {
          return typeof ev.new_device_id === "string" ? ev.new_device_id : null;
        }
      }
      return null;
    }

    const outCountWindows: Record<string, number> = {
      "f.out_count_10m": 10,
      "f.out_count_15m": 15,
      "f.out_count_20m": 20,
      "f.out_count_25m": 25,
      "f.out_count_30m": 30,
      "f.out_cnt_60m": 60,
    };
    if (name in outCountWindows) {
      const accId = this.currentAccountId();
      if (!accId) return null;
      const w = outCountWindows[name]!;
      let count = 0;
      for (const h of history) {
        if (
          isMoneyOut(h.event.type) &&
          (h.event as Record<string, unknown>).account_id === accId &&
          this.inWindow(h.ts, w)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (name === "f.out_new_sum_90m") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      let sum = 0;
      for (const h of history) {
        if (
          h.event.type === "TRANSFER" &&
          h.event.account_id === accId &&
          h.event.counterparty.first_seen === null &&
          this.inWindow(h.ts, 90)
        ) {
          sum += h.event.amount;
        }
      }
      return sum;
    }

    const outSumWindows: Record<string, number> = {
      "f.out_sum_15m": 15,
      "f.out_sum_30m": 30,
      "f.out_sum_30m_inc": 30,
      "f.out_sum_60m": 60,
      "f.out_sum_90m": 90,
    };
    if (name in outSumWindows) {
      const accId = this.currentAccountId();
      if (!accId) return null;
      const w = outSumWindows[name]!;
      let sum = 0;
      for (const h of history) {
        if (
          isMoneyOut(h.event.type) &&
          (h.event as Record<string, unknown>).account_id === accId &&
          this.inWindow(h.ts, w)
        ) {
          const amt = (h.event as Record<string, unknown>).amount;
          if (typeof amt === "number") sum += amt;
        }
      }
      if (
        name === "f.out_sum_30m_inc" &&
        isMoneyOut(this.event.type) &&
        this.currentAccountId() === accId
      ) {
        const amt = (this.event as Record<string, unknown>).amount;
        if (typeof amt === "number") sum += amt;
      }
      return sum;
    }

    if (name === "f.small_card_10m") {
      const cardId = this.currentCardId();
      if (!cardId) return null;
      let count = 0;
      for (const h of history) {
        if (
          h.event.type === "CARD_TXN" &&
          h.event.card_id === cardId &&
          h.event.amount <= 100 &&
          this.inWindow(h.ts, 10)
        ) {
          count += 1;
        }
      }
      return count;
    }

    if (name === "f.tr_max_60m") {
      const accId = this.currentAccountId();
      if (!accId) return null;
      let maxVal: number | null = null;
      for (const h of history) {
        if (
          h.event.type === "TRANSFER" &&
          h.event.account_id === accId &&
          this.inWindow(h.ts, 60)
        ) {
          if (maxVal === null || h.event.amount > maxVal)
            maxVal = h.event.amount;
        }
      }
      return maxVal;
    }

    return null;
  }
}
