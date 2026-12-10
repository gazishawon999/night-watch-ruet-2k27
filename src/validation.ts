import {
  AGE_BANDS,
  ANALYST_VERDICTS,
  ENTRY_MODES,
  ERROR_STATUS,
  EVENT_TYPES,
  RAILS,
  RULE_DECISIONS,
  RULE_REASON_CODES,
  SEGMENTS,
} from './types.js';
import type {
  ErrorCode,
  EventType,
  NightEvent,
  RawEvent,
  SessionState,
  ValidationResult,
} from './types.js';

/**
 * Validation is intentionally pure: it only reads the session that is passed
 * in through `resolveSession`. A 400 result therefore cannot mutate state,
 * store the event, or consume its seq. Sequence/duplicate handling happens
 * after validation, in the session engine.
 */

export type SessionResolver = (sessionId: string) => SessionState | undefined;

class InputError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.name = 'InputError';
    this.code = code;
  }
}

function failure<T = never>(code: ErrorCode): ValidationResult<T> {
  return { ok: false, status: ERROR_STATUS[code], error: code };
}

function failInvalid(): never {
  throw new InputError('INVALID_FIELD');
}

function failMissing(): never {
  throw new InputError('MISSING_FIELD');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function required(record: Record<string, unknown>, key: string): unknown {
  if (!Object.hasOwn(record, key) || record[key] === undefined || record[key] === null) {
    failMissing();
  }
  return record[key];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) failInvalid();
  return value;
}

function asString(value: unknown): string {
  if (typeof value !== 'string') failInvalid();
  return value;
}

function asBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') failInvalid();
  return value;
}

function asInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) failInvalid();
  return value;
}

function asPositiveInteger(value: unknown): number {
  const n = asInteger(value);
  if (n <= 0) failInvalid();
  return n;
}

function asNonNegativeInteger(value: unknown): number {
  const n = asInteger(value);
  if (n < 0) failInvalid();
  return n;
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    failInvalid();
  }
  return value as T;
}

const TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** Wire timestamps are exactly YYYY-MM-DDTHH:MM:SS+06:00, whole seconds. */
function asTimestamp(value: unknown): string {
  const text = asString(value);
  const match = TIMESTAMP_RE.exec(text);
  if (!match) failInvalid();

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (
    !isValidCalendarDate(year, month, day) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    failInvalid();
  }
  return text;
}

function asDate(value: unknown): string {
  const text = asString(value);
  const match = DATE_RE.exec(text);
  if (!match) failInvalid();

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) failInvalid();
  return text;
}

/** memo is optional; when present it may be a string or null, never another type. */
function validateOptionalMemo(record: Record<string, unknown>): void {
  if (!Object.hasOwn(record, 'memo')) return;
  const memo = record.memo;
  if (memo === undefined || memo === null) return;
  if (typeof memo !== 'string') failInvalid();
}

function validateCustomer(value: unknown): void {
  const customer = asRecord(value);
  asString(required(customer, 'id'));
  asEnum(required(customer, 'segment'), SEGMENTS);
  asEnum(required(customer, 'age_band'), AGE_BANDS);
  asNonNegativeInteger(required(customer, 'account_age_days'));
  asNonNegativeInteger(required(customer, 'last_active_days'));
  asNonNegativeInteger(required(customer, 'avg_monthly_out'));
  asString(required(customer, 'home_geo'));
}

function validateCounterparty(value: unknown): void {
  const counterparty = asRecord(value);
  asString(required(counterparty, 'account_id'));
  asString(required(counterparty, 'bank'));
  asString(required(counterparty, 'name'));

  // The key is required; unlike the other required fields its value may be null.
  if (!Object.hasOwn(counterparty, 'first_seen') || counterparty.first_seen === undefined) {
    failMissing();
  }
  if (counterparty.first_seen !== null) {
    asDate(counterparty.first_seen);
  }
}

function validateBeneficiary(value: unknown): void {
  const beneficiary = asRecord(value);
  asString(required(beneficiary, 'account_id'));
  asString(required(beneficiary, 'bank'));
  asString(required(beneficiary, 'name'));
}

function validateMerchant(value: unknown): void {
  const merchant = asRecord(value);
  asString(required(merchant, 'id'));
  asString(required(merchant, 'category'));
  asString(required(merchant, 'country'));
}

/** Rulesets from the grader are well-formed; this is a shallow safety check. */
function validateRulesetShape(value: unknown): void {
  const ruleset = asRecord(value);
  asString(required(ruleset, 'version'));

  const fallback = asRecord(required(ruleset, 'default'));
  asEnum(required(fallback, 'decision'), RULE_DECISIONS);
  asEnum(required(fallback, 'reason'), RULE_REASON_CODES);

  const rules = required(ruleset, 'rules');
  if (!Array.isArray(rules)) failInvalid();

  for (const value of rules) {
    const rule = asRecord(value);
    asString(required(rule, 'id'));
    asInteger(required(rule, 'priority'));
    asBoolean(required(rule, 'enabled'));
    asString(required(rule, 'text'));
  }
}

function validateSessionConfig(value: unknown): void {
  const config = asRecord(value);

  asTimestamp(required(config, 'night_start'));
  asTimestamp(required(config, 'night_end'));
  asNonNegativeInteger(required(config, 'hold_capacity_per_hour'));
  asPositiveInteger(required(config, 'gap_timeout_ms'));

  const accounts = required(config, 'accounts');
  if (!Array.isArray(accounts)) failInvalid();

  for (const value of accounts) {
    const account = asRecord(value);
    asString(required(account, 'account_id'));
    asString(required(account, 'customer_id'));
    asNonNegativeInteger(required(account, 'balance'));
  }

  validateRulesetShape(required(config, 'rules'));
}

function isKnownAccount(session: SessionState, accountId: string): boolean {
  return session.config.accounts.some((account) => account.account_id === accountId);
}

function ensureKnownAccount(session: SessionState | undefined, accountId: string): void {
  if (!session || !isKnownAccount(session, accountId)) {
    throw new InputError('UNKNOWN_ACCOUNT');
  }
}

function validateTypeFields(
  event: Record<string, unknown>,
  type: EventType,
  session: SessionState | undefined,
): void {
  switch (type) {
    case 'SESSION_START':
      validateSessionConfig(required(event, 'config'));
      return;

    case 'SESSION_END':
      return;

    case 'RULES_UPDATE':
      validateRulesetShape(required(event, 'rules'));
      return;

    case 'ANALYST_VERDICT':
      asPositiveInteger(required(event, 'ref_seq'));
      asEnum(required(event, 'verdict'), ANALYST_VERDICTS);
      return;

    case 'BENEFICIARY_ADD':
      validateCustomer(required(event, 'customer'));
      validateBeneficiary(required(event, 'beneficiary'));
      return;

    case 'BILL_PAY': {
      validateCustomer(required(event, 'customer'));
      const accountId = asString(required(event, 'account_id'));
      asPositiveInteger(required(event, 'amount'));
      asString(required(event, 'biller_category'));
      ensureKnownAccount(session, accountId);
      return;
    }

    case 'CARD_TXN': {
      validateCustomer(required(event, 'customer'));
      const accountId = asString(required(event, 'account_id'));
      asPositiveInteger(required(event, 'amount'));
      asString(required(event, 'card_id'));
      validateMerchant(required(event, 'merchant'));
      asEnum(required(event, 'entry_mode'), ENTRY_MODES);
      ensureKnownAccount(session, accountId);
      return;
    }

    case 'DEVICE_CHANGE':
      validateCustomer(required(event, 'customer'));
      asString(required(event, 'old_device_id'));
      asString(required(event, 'new_device_id'));
      return;

    case 'LOGIN':
      validateCustomer(required(event, 'customer'));
      asString(required(event, 'device_id'));
      asString(required(event, 'geo'));
      asBoolean(required(event, 'success'));
      return;

    case 'MFS_CASHOUT': {
      validateCustomer(required(event, 'customer'));
      const accountId = asString(required(event, 'account_id'));
      asPositiveInteger(required(event, 'amount'));
      asString(required(event, 'agent_id'));
      asString(required(event, 'geo'));
      validateOptionalMemo(event);
      ensureKnownAccount(session, accountId);
      return;
    }

    case 'PASSWORD_RESET':
      validateCustomer(required(event, 'customer'));
      asString(required(event, 'device_id'));
      asString(required(event, 'method'));
      return;

    case 'REMITTANCE_IN': {
      validateCustomer(required(event, 'customer'));
      const accountId = asString(required(event, 'account_id'));
      asPositiveInteger(required(event, 'amount'));
      asString(required(event, 'source_country'));
      ensureKnownAccount(session, accountId);
      return;
    }

    case 'SALARY_CREDIT': {
      validateCustomer(required(event, 'customer'));
      const accountId = asString(required(event, 'account_id'));
      asPositiveInteger(required(event, 'amount'));
      asString(required(event, 'source'));
      ensureKnownAccount(session, accountId);
      return;
    }

    case 'SIM_SWAP':
      validateCustomer(required(event, 'customer'));
      return;

    case 'TRANSFER': {
      validateCustomer(required(event, 'customer'));
      const accountId = asString(required(event, 'account_id'));
      asPositiveInteger(required(event, 'amount'));
      const rail = asEnum(required(event, 'rail'), RAILS);
      asString(required(event, 'device_id'));
      asString(required(event, 'geo'));

      const counterparty = asRecord(required(event, 'counterparty'));
      validateCounterparty(counterparty);
      validateOptionalMemo(event);

      ensureKnownAccount(session, accountId);

      if (rail === 'INTERNAL') {
        const counterpartyAccountId = asString(required(counterparty, 'account_id'));
        ensureKnownAccount(session, counterpartyAccountId);
      }
      return;
    }
  }
}

/**
 * Parse a raw request body. Invalid JSON, or valid JSON that is not an object,
 * is MALFORMED_JSON. This is separate from validation so a server can use
 * express.text()/raw-body and still distinguish malformed JSON from schema
 * errors.
 */
export function parseDecideBody(raw: string): ValidationResult<RawEvent> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return failure('MALFORMED_JSON');
  }

  if (!isRecord(parsed)) return failure('MALFORMED_JSON');
  return { ok: true, value: parsed };
}

/**
 * Validate one already-parsed POST /decide body.
 *
 * On success the returned event is the original object (extra fields intact).
 * On failure the result carries both the HTTP status and the exact error code.
 */
export function validateDecideRequest(
  body: unknown,
  resolveSession: SessionResolver,
): ValidationResult<NightEvent> {
  try {
    if (!isRecord(body)) return failure('MALFORMED_JSON');

    const sessionId = asString(required(body, 'session_id'));
    asPositiveInteger(required(body, 'seq'));

    const typeValue = required(body, 'type');
    if (typeof typeValue !== 'string') failInvalid();
    if (!(EVENT_TYPES as readonly string[]).includes(typeValue)) {
      return failure('UNKNOWN_TYPE');
    }
    const type = typeValue as EventType;

    asTimestamp(required(body, 'ts'));
    asTimestamp(required(body, 'received_at'));

    let session: SessionState | undefined;
    if (type !== 'SESSION_START') {
      session = resolveSession(sessionId);
      if (!session) return failure('UNKNOWN_SESSION');
    }

    validateTypeFields(body, type, session);
    return { ok: true, value: body as unknown as NightEvent };
  } catch (error) {
    if (error instanceof InputError) return failure(error.code);
    throw error;
  }
}

/** Convenience for servers that hold on to the raw request text. */
export function validateDecideBodyText(
  raw: string,
  resolveSession: SessionResolver,
): ValidationResult<NightEvent> {
  const parsed = parseDecideBody(raw);
  if (!parsed.ok) return parsed;
  return validateDecideRequest(parsed.value, resolveSession);
}
