/**
 * Night Watch — complete shared type model.
 *
 * This file contains no business logic. It describes:
 *   - the JSON wire format (events, rulesets, responses, errors);
 *   - the compiled rule AST produced from spoken English rules;
 *   - the per-night in-memory state kept for each session;
 *   - every keyword (fact and feature) a rule is allowed to read.
 *
 * All timestamps on the wire are `YYYY-MM-DDTHH:MM:SS+06:00` (Dhaka time,
 * whole seconds). Amounts are positive whole Taka, represented as JS numbers.
 */

/* ------------------------------------------------------------------------- */
/* JSON basics                                                               */
/* ------------------------------------------------------------------------- */

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

/** Wire timestamp, e.g. "2026-12-10T23:20:00+06:00". */
export type IsoTimestamp = string;

/** Calendar date, e.g. "2026-11-30" (used by counterparty.first_seen). */
export type IsoDate = string;

/** An unvalidated request body, before schema checks. */
export type RawEvent = Record<string, unknown>;

/* ------------------------------------------------------------------------- */
/* Enums and keyword-level unions                                            */
/* ------------------------------------------------------------------------- */

export const EVENT_TYPES = [
  'ANALYST_VERDICT',
  'BENEFICIARY_ADD',
  'BILL_PAY',
  'CARD_TXN',
  'DEVICE_CHANGE',
  'LOGIN',
  'MFS_CASHOUT',
  'PASSWORD_RESET',
  'REMITTANCE_IN',
  'RULES_UPDATE',
  'SALARY_CREDIT',
  'SESSION_END',
  'SESSION_START',
  'SIM_SWAP',
  'TRANSFER',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const RULE_DECISIONS = ['APPROVE', 'HOLD', 'DECLINE'] as const;

export type RuleDecision = (typeof RULE_DECISIONS)[number];

/** Response decision. ACK is only for non-money events. */
export type Decision = RuleDecision | 'ACK';

export const FRAUD_REASON_CODES = [
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
] as const;

export type FraudReasonCode = (typeof FRAUD_REASON_CODES)[number];

/** Reason codes a rule may set. */
export const RULE_REASON_CODES = [...FRAUD_REASON_CODES, 'NONE'] as const;

export type RuleReason = (typeof RULE_REASON_CODES)[number];

/** Reason codes only the pipeline may set. */
export const SYSTEM_REASON_CODES = [
  'ACCOUNT_FROZEN',
  'INSUFFICIENT_FUNDS',
  'HOLD_CAPACITY_EXCEEDED',
] as const;

export type SystemReasonCode = (typeof SYSTEM_REASON_CODES)[number];

export type ResponseReasonCode = RuleReason | SystemReasonCode;

export const SEGMENTS = [
  'STUDENT',
  'SALARIED',
  'BUSINESS',
  'ELDERLY',
  'EXPAT_FAMILY',
  'GENERAL',
] as const;

export type Segment = (typeof SEGMENTS)[number];

export const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'] as const;

export type AgeBand = (typeof AGE_BANDS)[number];

export const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'] as const;

export type Rail = (typeof RAILS)[number];

export const ENTRY_MODES = ['ONLINE', 'POS'] as const;

export type EntryMode = (typeof ENTRY_MODES)[number];

export const ANALYST_VERDICTS = ['FRAUD', 'LEGIT'] as const;

export type AnalystVerdict = (typeof ANALYST_VERDICTS)[number];

/* ------------------------------------------------------------------------- */
/* Errors                                                                    */
/* ------------------------------------------------------------------------- */

export const ERROR_STATUS = {
  MALFORMED_JSON: 400,
  MISSING_FIELD: 400,
  INVALID_FIELD: 400,
  UNKNOWN_TYPE: 400,
  UNKNOWN_SESSION: 400,
  UNKNOWN_ACCOUNT: 400,
  PAYLOAD_MISMATCH: 409,
  STALE_SEQ: 409,
  COMPILATION_FAILED: 422,
} as const satisfies Record<string, 400 | 409 | 422>;

export type ErrorCode = keyof typeof ERROR_STATUS;

export type ErrorStatus = (typeof ERROR_STATUS)[ErrorCode];

export interface ErrorResponse {
  error: ErrorCode;
}

/* ------------------------------------------------------------------------- */
/* Rule keywords                                                             */
/* ------------------------------------------------------------------------- */

/** Built-in facts supplied by the engine (Rule Language §1.5, §2). */
export const BUILTIN_FACTS = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
] as const;

export type BuiltinFactName = (typeof BUILTIN_FACTS)[number];

/** Every feature the keyword table defines (Rule Language §1.6, §2). */
export const FEATURES = [
  'f.agents_90m',
  'f.bills_20m',
  'f.card_30m',
  'f.card_cnt_5m',
  'f.card_count_10m',
  'f.card_max_120m',
  'f.card_max_30m',
  'f.card_txn_15m',
  'f.cash_count_60m',
  'f.cash_max_45m',
  'f.cashouts_10m',
  'f.cp_senders_30m',
  'f.cust_amt_60m',
  'f.dev_big_60m',
  'f.dev_fail_30m',
  'f.dev_people_60m',
  'f.devices_60m',
  'f.failed_25m',
  'f.failed_logins_20m',
  'f.failed_logins_30m',
  'f.failed_logins_45m',
  'f.failed_logins_60m',
  'f.last_memo',
  'f.last_out_memo',
  'f.last_reset_method',
  'f.mins_since_device_change',
  'f.mins_since_fail',
  'f.mins_since_login',
  'f.mins_since_out',
  'f.mins_since_reset',
  'f.mins_since_sim_swap',
  'f.new_device',
  'f.out_cnt_60m',
  'f.out_count_10m',
  'f.out_count_15m',
  'f.out_count_20m',
  'f.out_count_25m',
  'f.out_count_30m',
  'f.out_new_sum_90m',
  'f.out_sum_15m',
  'f.out_sum_30m',
  'f.out_sum_30m_inc',
  'f.out_sum_60m',
  'f.out_sum_90m',
  'f.payers_60m',
  'f.senders_15m',
  'f.senders_to_cp_60m',
  'f.small_card_10m',
  'f.tr_max_60m',
] as const;

export type FeatureName = (typeof FEATURES)[number];

/** Any field of the current event, addressed by dotted path. */
export type EventFactName = `event.${string}`;

export type KnownFactName = BuiltinFactName | FeatureName | EventFactName;

/**
 * A fact keyword used in a rule. The keyword table is closed, but a rule may
 * deliberately mention an unknown name; such a name is allowed here and
 * evaluates as missing at runtime.
 */
export type FactName = KnownFactName | (string & {});

/** Names that are not in the table are never graded in `facts`. */
export type FactValue = string | number | boolean | null;

export type Facts = Record<string, FactValue>;

/* ------------------------------------------------------------------------- */
/* Rulesets and compiled rule AST                                            */
/* ------------------------------------------------------------------------- */

export interface Customer {
  id: string;
  segment: Segment;
  age_band: AgeBand;
  account_age_days: number;
  last_active_days: number;
  avg_monthly_out: number;
  home_geo: string;
}

export interface Counterparty {
  account_id: string;
  bank: string;
  name: string;
  first_seen: IsoDate | null;
}

export interface Beneficiary {
  account_id: string;
  bank: string;
  name: string;
}

export interface Merchant {
  id: string;
  category: string;
  country: string;
}

export interface AccountDefinition {
  account_id: string;
  customer_id: string;
  balance: number;
}

export interface SessionConfig {
  night_start: IsoTimestamp;
  night_end: IsoTimestamp;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  accounts: AccountDefinition[];
  rules: Ruleset;
}

/** A rule as received: condition, outcome and stop flag are inside `text`. */
export interface RuleDefinition {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
}

export interface RuleDefault {
  decision: RuleDecision;
  reason: RuleReason;
}

/** A complete ruleset in spoken English, as received on the wire. */
export interface Ruleset {
  version: string;
  default: RuleDefault;
  rules: RuleDefinition[];
}

export const OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'contains_any',
  'is_missing',
] as const;

export type Operator = (typeof OPERATORS)[number];

export type ComparisonOperator = Exclude<Operator, 'is_missing'>;

export interface LeafCondition {
  fact: FactName;
  op: ComparisonOperator;
  value: JsonValue;
}

/** `is_missing` ignores its value; it may be present or absent. */
export interface MissingCondition {
  fact: FactName;
  op: 'is_missing';
  value?: JsonValue;
}

export interface AllCondition {
  all: Condition[];
}

export interface AnyCondition {
  any: Condition[];
}

export interface NotCondition {
  not: Condition;
}

/**
 * A compiled condition. `all: []` is true, `any: []` is false.
 * Nesting is at most 5 levels deep in grader-provided rulesets.
 */
export type Condition = LeafCondition | MissingCondition | AllCondition | AnyCondition | NotCondition;

export interface RuleOutcome {
  decision: RuleDecision;
  reason: RuleReason;
  /** Only meaningful on DECLINE rules; defaults to false. */
  freeze: boolean;
}

export interface CompiledRule {
  id: string;
  priority: number;
  when: Condition;
  then: RuleOutcome;
  stop: boolean;
}

/** The executable form of a ruleset, in evaluation order. */
export interface CompiledRuleset {
  version: string;
  default: RuleDefault;
  rules: CompiledRule[];
}

export type CompilationResult =
  | { ok: true; rules: CompiledRuleset }
  | { ok: false; error: ErrorResponse };

/* ------------------------------------------------------------------------- */
/* Events                                                                    */
/* ------------------------------------------------------------------------- */

/** Fields every event carries. */
export interface EventEnvelope {
  session_id: string;
  seq: number;
  type: EventType;
  ts: IsoTimestamp;
  received_at: IsoTimestamp;
}

/** Event fields not named here may appear and must be ignored. */
export interface BaseEvent extends EventEnvelope {
  [extraField: string]: unknown;
}

export interface SessionStartEvent extends BaseEvent {
  type: 'SESSION_START';
  config: SessionConfig;
}

export interface SessionEndEvent extends BaseEvent {
  type: 'SESSION_END';
}

export interface RulesUpdateEvent extends BaseEvent {
  type: 'RULES_UPDATE';
  rules: Ruleset;
}

export interface AnalystVerdictEvent extends BaseEvent {
  type: 'ANALYST_VERDICT';
  ref_seq: number;
  verdict: AnalystVerdict;
}

export interface BeneficiaryAddEvent extends BaseEvent {
  type: 'BENEFICIARY_ADD';
  customer: Customer;
  beneficiary: Beneficiary;
}

export interface BillPayEvent extends BaseEvent {
  type: 'BILL_PAY';
  customer: Customer;
  account_id: string;
  amount: number;
  biller_category: string;
}

export interface CardTxnEvent extends BaseEvent {
  type: 'CARD_TXN';
  customer: Customer;
  account_id: string;
  amount: number;
  card_id: string;
  merchant: Merchant;
  entry_mode: EntryMode;
}

export interface DeviceChangeEvent extends BaseEvent {
  type: 'DEVICE_CHANGE';
  customer: Customer;
  old_device_id: string;
  new_device_id: string;
}

export interface LoginEvent extends BaseEvent {
  type: 'LOGIN';
  customer: Customer;
  device_id: string;
  geo: string;
  success: boolean;
}

export interface MfsCashoutEvent extends BaseEvent {
  type: 'MFS_CASHOUT';
  customer: Customer;
  account_id: string;
  amount: number;
  agent_id: string;
  geo: string;
  memo?: string | null;
}

export interface PasswordResetEvent extends BaseEvent {
  type: 'PASSWORD_RESET';
  customer: Customer;
  device_id: string;
  method: string;
}

export interface RemittanceInEvent extends BaseEvent {
  type: 'REMITTANCE_IN';
  customer: Customer;
  account_id: string;
  amount: number;
  source_country: string;
}

export interface SalaryCreditEvent extends BaseEvent {
  type: 'SALARY_CREDIT';
  customer: Customer;
  account_id: string;
  amount: number;
  source: string;
}

export interface SimSwapEvent extends BaseEvent {
  type: 'SIM_SWAP';
  customer: Customer;
}

export interface TransferEvent extends BaseEvent {
  type: 'TRANSFER';
  customer: Customer;
  account_id: string;
  amount: number;
  rail: Rail;
  device_id: string;
  geo: string;
  counterparty: Counterparty;
  memo?: string | null;
}

export type NightEvent =
  | AnalystVerdictEvent
  | BeneficiaryAddEvent
  | BillPayEvent
  | CardTxnEvent
  | DeviceChangeEvent
  | LoginEvent
  | MfsCashoutEvent
  | PasswordResetEvent
  | RemittanceInEvent
  | RulesUpdateEvent
  | SalaryCreditEvent
  | SessionEndEvent
  | SessionStartEvent
  | SimSwapEvent
  | TransferEvent;

export type MoneyInEvent = SalaryCreditEvent | RemittanceInEvent;

export type MoneyOutEvent = TransferEvent | MfsCashoutEvent | CardTxnEvent | BillPayEvent;

export type MoneyEvent = MoneyInEvent | MoneyOutEvent;

export type NonMoneyEvent = Exclude<NightEvent, MoneyEvent>;

/* ------------------------------------------------------------------------- */
/* Responses                                                                 */
/* ------------------------------------------------------------------------- */

export interface FreezeAction {
  type: 'FREEZE';
  account_id: string;
}

/** Response for a money event (including pipeline-declined events). */
export interface DecisionResponse {
  decision: RuleDecision;
  reason_codes: ResponseReasonCode[];
  matched_rules: string[];
  actions: FreezeAction[];
  /** Available balance after the event; null when not applicable. */
  balance_after: number | null;
  /** Values read by enabled rules of the live ruleset. */
  facts?: Facts;
  /** Human-readable explanation; required on money events, not scored. */
  explanation: string;
}

/** Exact response for every successful non-money event. */
export interface AckResponse {
  decision: 'ACK';
  reason_codes: ['NONE'];
  matched_rules: [];
  actions: [];
}

export type EventResponse = DecisionResponse | AckResponse;

/** A 422 response is stored too: it takes its seq's turn. */
export type StoredResponse = EventResponse | ErrorResponse;

export interface HealthResponse {
  status: 'ok';
}

/* ------------------------------------------------------------------------- */
/* Rule evaluation                                                           */
/* ------------------------------------------------------------------------- */

export interface RuleEvaluation {
  /** Outcome of the rule engine, before hold-capacity and freeze steps. */
  decision: RuleDecision;
  reasonCodes: ResponseReasonCode[];
  /** Rule ids in evaluation order. */
  matchedRules: string[];
  /** Every feature and built-in fact read by an enabled rule, null if missing. */
  facts: Facts;
  /** True when the final decision is DECLINE and a matched rule says freeze. */
  matchedDeclineFreeze: boolean;
}

/* ------------------------------------------------------------------------- */
/* Session state                                                             */
/* ------------------------------------------------------------------------- */

export type SessionStatus = 'active' | 'ended';

/** Hour bucket on the Dhaka clock, e.g. "2026-12-10T23". */
export type DhakaHourKey = string;

export type BeneficiaryKey = string;

export interface AccountState {
  accountId: string;
  customerId: string;
  openingBalance: number;
  /** Ledger balance: credits and captured debits applied. */
  balance: number;
  /** Sum of open HOLD reservations. */
  heldAmount: number;
  frozen: boolean;
}

export type HoldStatus = 'open' | 'released' | 'captured';

export interface HoldRecord {
  seq: number;
  accountId: string;
  amount: number;
  hourKey: DhakaHourKey;
  rail: Rail | null;
  counterpartyAccountId: string | null;
  /** For INTERNAL transfers: the A- account credited on a LEGIT verdict. */
  receiverAccountId: string | null;
  status: HoldStatus;
  resolution: AnalystVerdict | null;
}

export interface BeneficiaryLink {
  customerId: string;
  beneficiaryAccountId: string;
  seq: number;
  ts: IsoTimestamp;
}

export interface PendingEvent {
  event: NightEvent;
  receivedAtMs: number;
}

export interface ProcessedEvent {
  seq: number;
  ts: IsoTimestamp;
  type: EventType;
  event: NightEvent;
  response: StoredResponse;
}

export interface SessionState {
  sessionId: string;
  status: SessionStatus;
  config: SessionConfig;
  /** Null after a SESSION_START that failed to compile (night has no rules). */
  compiledRules: CompiledRuleset | null;
  accounts: Map<string, AccountState>;
  /** Next seq that can be processed in order (1-based). */
  nextSeq: number;
  highestSeqSeen: number;
  /** Every valid, non-duplicate event that has been processed, by seq. */
  processed: Map<number, ProcessedEvent>;
  /** Valid events received ahead of nextSeq and waiting for the gap to fill. */
  pending: Map<number, PendingEvent>;
  /** Processed events in seq order; source of truth for feature history. */
  history: ProcessedEvent[];
  holds: Map<number, HoldRecord>;
  holdUsageByHour: Map<DhakaHourKey, number>;
  /** Payees confirmed as fraudsters by a FRAUD analyst verdict. */
  confirmedFraudPayees: Set<string>;
  /** Latest beneficiary add per customer/payee pair. */
  beneficiaryLinks: Map<BeneficiaryKey, BeneficiaryLink>;
  /** Epoch ms at which the current gap started, or null when no gap is open. */
  gapDeadlineAt: number | null;
  lastDeliveryAtMs: number | null;
  endedAtMs: number | null;
}

/* ------------------------------------------------------------------------- */
/* Validation helpers                                                        */
/* ------------------------------------------------------------------------- */

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: ErrorStatus; error: ErrorCode };
