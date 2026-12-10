import { collectResponseFactNames, dhakaHourKey, FactComputer } from './features.js';
import type {
  AccountState,
  AckResponse,
  AnalystVerdictEvent,
  CompiledRuleset,
  Condition,
  DecisionResponse,
  EventResponse,
  FactValue,
  Facts,
  FreezeAction,
  HoldRecord,
  MoneyInEvent,
  MoneyOutEvent,
  NightEvent,
  ProcessedEvent,
  RuleDecision,
  RuleEvaluation,
  ResponseReasonCode,
  SessionState,
} from './types.js';

/**
 * Deterministic rule evaluation and the bank's decision pipeline.
 *
 * The engine mutates one session's money state (balances, holds, freezes) and
 * returns the response body. It deliberately does not handle sequencing,
 * duplicates, gaps, storing responses or compiling rules: those belong to the
 * HTTP/session layer. `session.history` must already contain every earlier
 * processed event before `processEvent` is called.
 */

/* ------------------------------------------------------------------------- */
/* Condition evaluation                                                      */
/* ------------------------------------------------------------------------- */

export type FactResolver = (name: string) => FactValue;

function strictEqual(fact: FactValue, value: unknown): boolean {
  if (fact === null) return false;
  if (typeof fact !== typeof value) return false;

  if (typeof fact === 'number') {
    return typeof value === 'number' && Number.isFinite(value) && fact === value;
  }
  if (typeof fact === 'string' || typeof fact === 'boolean') {
    return fact === value;
  }
  return false;
}

function normalizeText(value: string): string {
  return value.normalize('NFC').toLowerCase();
}

function evaluateLeaf(
  factName: string,
  op: string,
  value: unknown,
  resolve: FactResolver,
): boolean {
  const fact = resolve(factName);

  if (op === 'is_missing') return fact === null;
  if (fact === null) return false;

  switch (op) {
    case 'eq':
      return strictEqual(fact, value);

    case 'neq': {
      // neq also requires the value to have the fact's JSON type: a
      // mismatched type is false, not true (only a surrounding `not` flips it).
      if (typeof fact !== typeof value) return false;
      if (typeof fact === 'number') {
        return typeof value === 'number' && Number.isFinite(value) && fact !== value;
      }
      return fact !== value;
    }

    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof fact !== 'number' || typeof value !== 'number') return false;
      if (!Number.isFinite(value)) return false;
      if (op === 'gt') return fact > value;
      if (op === 'gte') return fact >= value;
      if (op === 'lt') return fact < value;
      return fact <= value;
    }

    case 'in':
    case 'not_in': {
      if (!Array.isArray(value)) return false;
      const found = value.some((item) => strictEqual(fact, item));
      return op === 'in' ? found : !found;
    }

    case 'contains_any': {
      if (typeof fact !== 'string' || !Array.isArray(value)) return false;
      const haystack = normalizeText(fact);
      return value.some(
        (item) => typeof item === 'string' && haystack.includes(normalizeText(item)),
      );
    }

    default:
      return false;
  }
}

/** Evaluate a compiled condition. Missing facts are false except is_missing. */
export function evaluateCondition(condition: Condition, resolve: FactResolver): boolean {
  if ('all' in condition) {
    return condition.all.every((child) => evaluateCondition(child, resolve));
  }
  if ('any' in condition) {
    return condition.any.some((child) => evaluateCondition(child, resolve));
  }
  if ('not' in condition) {
    return !evaluateCondition(condition.not, resolve);
  }

  return evaluateLeaf(condition.fact, condition.op, condition.value, resolve);
}

/* ------------------------------------------------------------------------- */
/* Rule engine                                                               */
/* ------------------------------------------------------------------------- */

/** Ascending id in code-point order, used to break priority ties. */
function compareRuleOrder(left: { id: string; priority: number }, right: { id: string; priority: number }): number {
  if (left.priority !== right.priority) return left.priority - right.priority;

  const a = Array.from(left.id);
  const b = Array.from(right.id);
  const length = Math.min(a.length, b.length);

  for (let index = 0; index < length; index += 1) {
    const ap = a[index]?.codePointAt(0) ?? 0;
    const bp = b[index]?.codePointAt(0) ?? 0;
    if (ap !== bp) return ap - bp;
  }
  return a.length - b.length;
}

/**
 * Evaluate the live ruleset for one event.
 *
 * Rules are ordered by priority ascending, ties by id in code-point order. A
 * matching rule applies its outcome in evaluation order (later matches
 * override earlier ones) and adds its id and reason. `stop: true` ends
 * evaluation. With no match, the ruleset default applies. Facts describe every
 * built-in fact and feature read by any enabled rule, matched or not.
 */
export function evaluateRules(
  session: SessionState,
  event: NightEvent,
  ruleset: CompiledRuleset,
): RuleEvaluation {
  const orderedRules = [...ruleset.rules].sort(compareRuleOrder);
  const orderedRuleset: CompiledRuleset = { ...ruleset, rules: orderedRules };

  const computer = new FactComputer(session, event);
  const facts = computer.computeFacts(collectResponseFactNames(orderedRuleset));
  const resolve: FactResolver = (name) => computer.get(name);

  let decision: RuleDecision = ruleset.default.decision;
  const reasonCodes: ResponseReasonCode[] = [];
  const matchedRules: string[] = [];
  let matchedDeclineFreeze = false;

  for (const rule of orderedRules) {
    if (!evaluateCondition(rule.when, resolve)) continue;

    matchedRules.push(rule.id);
    reasonCodes.push(rule.then.reason);
    decision = rule.then.decision;

    if (rule.then.decision === 'DECLINE' && rule.then.freeze) {
      matchedDeclineFreeze = true;
    }

    if (rule.stop) break;
  }

  if (matchedRules.length === 0) {
    reasonCodes.push(ruleset.default.reason);
  }

  return { decision, reasonCodes, matchedRules, facts, matchedDeclineFreeze };
}

/* ------------------------------------------------------------------------- */
/* Pipeline helpers                                                          */
/* ------------------------------------------------------------------------- */

function available(account: AccountState): number {
  return account.balance - account.heldAmount;
}

function requireAccount(session: SessionState, accountId: string): AccountState {
  const account = session.accounts.get(accountId);
  if (!account) {
    throw new Error(`Unknown account reached the engine: ${accountId}`);
  }
  return account;
}

function moneyAccountId(event: MoneyInEvent | MoneyOutEvent): string {
  return event.account_id;
}

function isMoneyInEvent(event: NightEvent): event is MoneyInEvent {
  return event.type === 'SALARY_CREDIT' || event.type === 'REMITTANCE_IN';
}

function isMoneyOutEvent(event: NightEvent): event is MoneyOutEvent {
  return (
    event.type === 'TRANSFER' ||
    event.type === 'MFS_CASHOUT' ||
    event.type === 'CARD_TXN' ||
    event.type === 'BILL_PAY'
  );
}

function internalReceiver(event: MoneyOutEvent): string | null {
  if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
    return event.counterparty.account_id;
  }
  return null;
}

function creditAccount(session: SessionState, accountId: string, amount: number): void {
  const receiver = session.accounts.get(accountId);
  if (receiver) receiver.balance += amount;
}

function formatFactValue(value: FactValue): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

function explainRules(
  decision: RuleDecision,
  reasonCodes: readonly ResponseReasonCode[],
  matchedRules: readonly string[],
  facts: Facts,
  note?: string,
): string {
  const reasons = reasonCodes.length > 0 ? reasonCodes.join(', ') : 'NONE';
  const head = matchedRules.length > 0
    ? `${decision} by ${matchedRules.join(', ')} (${reasons})`
    : `${decision} by default (${reasons})`;
  const prefix = note ? `${head}; ${note}` : head;

  const entries = Object.entries(facts).map(
    ([name, value]) => `${name}=${formatFactValue(value)}`,
  );

  return entries.length > 0
    ? `${prefix}; facts: ${entries.join(', ')}.`
    : `${prefix}; no facts read.`;
}

function ack(): AckResponse {
  return { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
}

function systemDecline(
  account: AccountState,
  code: 'ACCOUNT_FROZEN' | 'INSUFFICIENT_FUNDS',
  explanation: string,
): DecisionResponse {
  return {
    decision: 'DECLINE',
    reason_codes: [code],
    matched_rules: [],
    actions: [],
    balance_after: available(account),
    explanation,
  };
}

/* ------------------------------------------------------------------------- */
/* Money pipeline                                                            */
/* ------------------------------------------------------------------------- */

function liveRuleset(session: SessionState): CompiledRuleset {
  if (session.compiledRules) return session.compiledRules;

  // A failed SESSION_START leaves the night with no rules but with the
  // ruleset's default. config.rules still holds that incoming ruleset.
  return {
    version: session.config.rules.version,
    default: {
      decision: session.config.rules.default.decision,
      reason: session.config.rules.default.reason,
    },
    rules: [],
  };
}

function processMoneyIn(
  session: SessionState,
  event: MoneyInEvent,
): DecisionResponse {
  const account = requireAccount(session, moneyAccountId(event));
  account.balance += event.amount;

  return {
    decision: 'APPROVE',
    reason_codes: ['NONE'],
    matched_rules: [],
    actions: [],
    balance_after: available(account),
    explanation: `Approved ${event.type} of ${event.amount}; available balance ${available(account)}.`,
  };
}

function createHold(
  session: SessionState,
  event: MoneyOutEvent,
  accountId: string,
  hourKey: string,
): HoldRecord {
  const receiver = internalReceiver(event);
  const hold: HoldRecord = {
    seq: event.seq,
    accountId,
    amount: event.amount,
    hourKey,
    rail: event.type === 'TRANSFER' ? event.rail : null,
    counterpartyAccountId:
      event.type === 'TRANSFER' ? event.counterparty.account_id : null,
    receiverAccountId: receiver,
    status: 'open',
    resolution: null,
  };
  session.holds.set(event.seq, hold);
  return hold;
}

function processMoneyOut(
  session: SessionState,
  event: MoneyOutEvent,
): DecisionResponse {
  const accountId = moneyAccountId(event);
  const account = requireAccount(session, accountId);

  // Step 2: frozen account.
  if (account.frozen) {
    return systemDecline(
      account,
      'ACCOUNT_FROZEN',
      `Declined: account ${accountId} is frozen.`,
    );
  }

  // Step 3: insufficient available balance.
  if (available(account) < event.amount) {
    return systemDecline(
      account,
      'INSUFFICIENT_FUNDS',
      `Declined: available balance ${available(account)} is below the amount ${event.amount}.`,
    );
  }

  // Step 4: the live ruleset.
  const evaluation = evaluateRules(session, event, liveRuleset(session));
  let decision = evaluation.decision;
  let reasonCodes = [...evaluation.reasonCodes];
  const matchedRules = [...evaluation.matchedRules];

  // Step 5: hourly hold capacity, by the Dhaka clock.
  const hourKey = dhakaHourKey(event.ts);
  let holdNote: string | undefined;

  if (decision === 'HOLD') {
    const used = session.holdUsageByHour.get(hourKey) ?? 0;
    const capacity = session.config.hold_capacity_per_hour;

    if (used >= capacity) {
      decision = 'APPROVE';
      reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
      holdNote = 'hold capacity exceeded';
    } else {
      session.holdUsageByHour.set(hourKey, used + 1);
    }
  }

  // Step 6: freeze on a final DECLINE when a matched DECLINE rule says so.
  const actions: FreezeAction[] = [];

  if (decision === 'DECLINE' && evaluation.matchedDeclineFreeze) {
    actions.push({ type: 'FREEZE', account_id: accountId });
    account.frozen = true;
  }

  // Step 7: apply the money effect.
  if (decision === 'APPROVE') {
    account.balance -= event.amount;
    const receiver = internalReceiver(event);
    if (receiver) creditAccount(session, receiver, event.amount);
  } else if (decision === 'HOLD') {
    account.heldAmount += event.amount;
    createHold(session, event, accountId, hourKey);
  }

  return {
    decision,
    reason_codes: reasonCodes,
    matched_rules: matchedRules,
    actions,
    balance_after: available(account),
    facts: evaluation.facts,
    explanation: explainRules(
      decision,
      reasonCodes,
      matchedRules,
      evaluation.facts,
      holdNote,
    ),
  };
}

/* ------------------------------------------------------------------------- */
/* Analyst verdicts                                                          */
/* ------------------------------------------------------------------------- */

function storedDecision(target: ProcessedEvent | undefined): string | null {
  if (!target) return null;
  if (!('decision' in target.response)) return null;
  return target.response.decision;
}

/**
 * Apply the money effects of an analyst verdict and return the plain ACK.
 *
 * §10.4: only a still-open HOLD is affected. FRAUD releases the reservation;
 * LEGIT captures it and, for an INTERNAL transfer, credits the receiver.
 * A FRAUD verdict on any processed TRANSFER also confirms its payee.
 */
function processAnalystVerdict(
  session: SessionState,
  event: AnalystVerdictEvent,
): AckResponse {
  const target = session.processed.get(event.ref_seq);

  if (target && storedDecision(target) === 'HOLD') {
    const hold = session.holds.get(event.ref_seq);
    const account = hold ? session.accounts.get(hold.accountId) : undefined;

    if (hold && account && hold.status === 'open') {
      hold.resolution = event.verdict;

      if (event.verdict === 'FRAUD') {
        hold.status = 'released';
        account.heldAmount = Math.max(0, account.heldAmount - hold.amount);
      } else {
        hold.status = 'captured';
        account.balance -= hold.amount;
        account.heldAmount = Math.max(0, account.heldAmount - hold.amount);
        if (hold.receiverAccountId) {
          creditAccount(session, hold.receiverAccountId, hold.amount);
        }
      }
    }
  }

  if (event.verdict === 'FRAUD' && target?.event.type === 'TRANSFER') {
    session.confirmedFraudPayees.add(target.event.counterparty.account_id);
  }

  return ack();
}

/* ------------------------------------------------------------------------- */
/* Public entry point                                                        */
/* ------------------------------------------------------------------------- */

/**
 * Process one valid, new event against a session.
 *
 * This mutates balances, holds, freezes and confirmed-payee state, but never
 * session.processed, session.history or sequence bookkeeping. Callers must add
 * the response to `processed` and the event to `history` afterwards.
 */
export function processEvent(session: SessionState, event: NightEvent): EventResponse {
  if (isMoneyInEvent(event)) return processMoneyIn(session, event);
  if (isMoneyOutEvent(event)) return processMoneyOut(session, event);

  switch (event.type) {
    case 'ANALYST_VERDICT':
      return processAnalystVerdict(session, event);

    case 'SESSION_END':
      session.status = 'ended';
      session.endedAtMs = Date.parse(event.ts);
      return ack();

    default:
      return ack();
  }
}
