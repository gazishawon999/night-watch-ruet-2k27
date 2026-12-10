import { GoogleGenAI } from "@google/genai";
import { OPERATORS, RULE_DECISIONS, RULE_REASON_CODES } from "./types.js";
import type {
  ComparisonOperator,
  CompiledRule,
  CompiledRuleset,
  Condition,
  JsonValue,
  RuleDecision,
  RuleDefinition,
  RuleDefault,
  RuleOutcome,
  RuleReason,
  Ruleset,
} from "./types.js";

const PRIMARY_MODEL = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
const COMPILE_BUDGET_MS = Number(process.env.GEMINI_BUDGET_MS ?? 4_000);
const ATTEMPT_TIMEOUT_MS = Number(process.env.GEMINI_ATTEMPT_MS ?? 2_500);
const COMPILE_CONCURRENCY = Number(process.env.GEMINI_CONCURRENCY ?? 4);
const CACHE_LIMIT = 2_000;

export class CompilationError extends Error {
  readonly code = "COMPILATION_FAILED" as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CompilationError";
  }
}

interface RuleFragment {
  when: Condition;
  then: RuleOutcome;
  stop: boolean;
}

const RULE_DECISION_SET: ReadonlySet<string> = new Set(RULE_DECISIONS);
const RULE_REASON_SET: ReadonlySet<string> = new Set(RULE_REASON_CODES);
const OPERATOR_SET: ReadonlySet<string> = new Set(OPERATORS);

export const SYSTEM_PROMPT = `You are the Night Watch rule compiler. You translate spoken English fraud rules into the exact compiled rule JSON used by the bank's deterministic rule engine.

Return JSON only. Never return prose, comments, or markdown fences.

INPUT
{ "rules": [ { "index": 0, "text": "spoken English rule" }, ... ] }

OUTPUT
{ "rules": [
  {
    "index": 0,
    "when": <condition>,
    "then": { "decision": "APPROVE" | "HOLD" | "DECLINE", "reason": <reason-code>, "freeze": true | false },
    "stop": true | false
  }
] }

CONDITION GRAMMAR
- Leaf: { "fact": "<keyword>", "op": "<operator>", "value": <JSON value> }
- All: { "all": [ <condition>, ... ] }
- Any: { "any": [ <condition>, ... ] }
- Not: { "not": <condition> }
Operators: eq, neq, gt, gte, lt, lte, in, not_in, contains_any, is_missing.

KEYWORD TABLE
Event types: ANALYST_VERDICT, BENEFICIARY_ADD, BILL_PAY, CARD_TXN, DEVICE_CHANGE, LOGIN, MFS_CASHOUT, PASSWORD_RESET, REMITTANCE_IN, RULES_UPDATE, SALARY_CREDIT, SESSION_END, SESSION_START, SIM_SWAP, TRANSFER.
Event fields: event.type, event.amount, event.account_id, event.customer.id, event.customer.segment, event.customer.age_band, event.customer.account_age_days, event.customer.last_active_days, event.customer.avg_monthly_out, event.customer.home_geo, event.geo, event.device_id, event.rail, event.memo, event.counterparty.account_id, event.counterparty.bank, event.counterparty.name, event.counterparty.first_seen, event.agent_id, event.card_id, event.merchant.id, event.merchant.category, event.merchant.country, event.entry_mode, event.biller_category, event.source, event.source_country, event.success, event.old_device_id, event.new_device_id, event.method, event.beneficiary.account_id, event.beneficiary.bank, event.beneficiary.name, event.ref_seq, event.verdict.
Built-in facts: account.balance, txn.hour, txn.geo_is_home, txn.amount_pct_of_monthly_avg, counterparty.is_new, counterparty.first_seen_days, counterparty.confirmed_fraud, counterparty.mins_since_beneficiary_add.
Features: f.agents_90m, f.bills_20m, f.card_30m, f.card_cnt_5m, f.card_count_10m, f.card_max_120m, f.card_max_30m, f.card_txn_15m, f.cash_count_60m, f.cash_max_45m, f.cashouts_10m, f.cp_senders_30m, f.cust_amt_60m, f.dev_big_60m, f.dev_fail_30m, f.dev_people_60m, f.devices_60m, f.failed_25m, f.failed_logins_20m, f.failed_logins_30m, f.failed_logins_45m, f.failed_logins_60m, f.last_memo, f.last_out_memo, f.last_reset_method, f.mins_since_device_change, f.mins_since_fail, f.mins_since_login, f.mins_since_out, f.mins_since_reset, f.mins_since_sim_swap, f.new_device, f.out_cnt_60m, f.out_count_10m, f.out_count_15m, f.out_count_20m, f.out_count_25m, f.out_count_30m, f.out_new_sum_90m, f.out_sum_15m, f.out_sum_30m, f.out_sum_30m_inc, f.out_sum_60m, f.out_sum_90m, f.payers_60m, f.senders_15m, f.senders_to_cp_60m, f.small_card_10m, f.tr_max_60m.`;

/* ------------------------------------------------------------------------- */
/* Deterministic English Rule Parser (Reliable Fallback)                     */
/* ------------------------------------------------------------------------- */

function extractComparison(
  clause: string,
): { op: ComparisonOperator; value: number } | null {
  let m =
    /(-?\d+)\s+(?:taka\s+|minutes?\s+(?:ago\s+)?|times?\s+|percent\s+|days?\s+)?or\s+more/i.exec(
      clause,
    );
  if (m) return { op: "gte", value: Number(m[1]) };

  m = /at\s+least\s+(-?\d+)/i.exec(clause);
  if (m) return { op: "gte", value: Number(m[1]) };

  m =
    /(-?\d+)\s+(?:taka\s+|minutes?\s+(?:ago\s+)?|times?\s+|percent\s+|days?\s+)?or\s+less/i.exec(
      clause,
    );
  if (m) return { op: "lte", value: Number(m[1]) };

  m = /no\s+more\s+than\s+(-?\d+)/i.exec(clause);
  if (m) return { op: "lte", value: Number(m[1]) };

  m = /at\s+most\s+(-?\d+)/i.exec(clause);
  if (m) return { op: "lte", value: Number(m[1]) };

  m = /more\s+than\s+(-?\d+)/i.exec(clause);
  if (m) return { op: "gt", value: Number(m[1]) };

  m = /less\s+than\s+(-?\d+)/i.exec(clause);
  if (m) return { op: "lt", value: Number(m[1]) };

  m = /(?:is\s+not\s+equal\s+to|is\s+something\s+other\s+than)\s+(-?\d+)/i.exec(
    clause,
  );
  if (m) return { op: "neq", value: Number(m[1]) };

  m = /(?:is\s+equal\s+to|equals)\s+(-?\d+)/i.exec(clause);
  if (m) return { op: "eq", value: Number(m[1]) };

  return null;
}

function extractQuotedStrings(clause: string): string[] {
  const results: string[] = [];
  const re = /"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clause)) !== null) {
    results.push(match[1] ?? "");
  }
  return results;
}

function parseSingleClause(rawClause: string): Condition | null {
  const clause = rawClause.trim();
  if (!clause) return null;

  // Negated wrapper: "it is not the case that ..."
  const notMatch = /^it\s+is\s+not\s+the\s+case\s+that\s+([\s\S]+)$/i.exec(
    clause,
  );
  if (notMatch?.[1]) {
    const inner = parseConditionText(notMatch[1]);
    return inner ? { not: inner } : null;
  }

  // SIM swap minutes
  if (/sim\s+(?:was\s+swapped|swap)/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp)
      return { fact: "f.mins_since_sim_swap", op: cmp.op, value: cmp.value };
  }

  // Device change minutes
  if (/device\s+(?:was\s+changed|change)/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp)
      return {
        fact: "f.mins_since_device_change",
        op: cmp.op,
        value: cmp.value,
      };
  }

  // Password reset minutes
  if (/password\s+(?:was\s+reset|reset)/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp)
      return { fact: "f.mins_since_reset", op: cmp.op, value: cmp.value };
  }

  // Beneficiary add minutes
  if (/added\s+this\s+payee\s+as\s+a\s+beneficiary/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp)
      return {
        fact: "counterparty.mins_since_beneficiary_add",
        op: cmp.op,
        value: cmp.value,
      };
  }

  // Failed logins count
  if (/failed\s+to\s+log\s+in|failed\s+logins?/i.test(clause)) {
    const cmp = extractComparison(clause);
    const winMatch = /in\s+the\s+(\d+)\s+minutes/i.exec(clause);
    const w = winMatch ? Number(winMatch[1]) : 45;
    const fact =
      w === 20
        ? "f.failed_logins_20m"
        : w === 25
          ? "f.failed_25m"
          : w === 30
            ? "f.failed_logins_30m"
            : w === 60
              ? "f.failed_logins_60m"
              : "f.failed_logins_45m";
    if (cmp) return { fact, op: cmp.op, value: cmp.value };
  }

  // Transfer to new payee
  if (/never\s+paid\s+before/i.test(clause)) {
    return { fact: "counterparty.is_new", op: "eq", value: true };
  }

  // Confirmed fraud payee
  if (/confirmed\s+(?:this\s+payee\s+)?as\s+a\s+fraudster/i.test(clause)) {
    return { fact: "counterparty.confirmed_fraud", op: "eq", value: true };
  }

  // Outgoing payments count
  if (/outgoing\s+payments?/i.test(clause) && !/sum|total/i.test(clause)) {
    const cmp = extractComparison(clause);
    const winMatch = /in\s+the\s+(\d+)\s+minutes/i.exec(clause);
    const w = winMatch ? Number(winMatch[1]) : 10;
    const fact =
      w === 60
        ? "f.out_cnt_60m"
        : w === 15 || w === 20 || w === 25 || w === 30
          ? `f.out_count_${w}m`
          : "f.out_count_10m";
    if (cmp) return { fact, op: cmp.op, value: cmp.value };
  }

  // Outgoing payments sum
  if (/outgoing\s+payments?/i.test(clause) && /sum|total/i.test(clause)) {
    const cmp = extractComparison(clause);
    const winMatch = /in\s+the\s+(\d+)\s+minutes/i.exec(clause);
    const w = winMatch ? Number(winMatch[1]) : 30;
    const inc = /including\s+this/i.test(clause);
    const fact = inc ? "f.out_sum_30m_inc" : `f.out_sum_${w}m`;
    if (cmp) return { fact, op: cmp.op, value: cmp.value };
  }

  // Monthly average percentage
  if (/monthly\s+average/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp)
      return {
        fact: "txn.amount_pct_of_monthly_avg",
        op: cmp.op,
        value: cmp.value,
      };
  }

  // Account age / last active days
  if (/last\s+active/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp)
      return {
        fact: "event.customer.last_active_days",
        op: cmp.op,
        value: cmp.value,
      };
  }
  if (/account\s+age/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp)
      return {
        fact: "event.customer.account_age_days",
        op: cmp.op,
        value: cmp.value,
      };
  }

  // Amount check
  if (/\bamount\b/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp) return { fact: "event.amount", op: cmp.op, value: cmp.value };
  }

  // Memo contains_any
  if (/\bmemo\b/i.test(clause) && /contains\s+any/i.test(clause)) {
    const strs = extractQuotedStrings(clause);
    return { fact: "event.memo", op: "contains_any", value: strs };
  }

  // Rail check
  if (/\brail\b|\bsent\s+by\b/i.test(clause)) {
    for (const rail of ["NPSB", "BEFTN", "RTGS", "INTERNAL"]) {
      if (clause.includes(rail)) {
        return { fact: "event.rail", op: "eq", value: rail };
      }
    }
  }

  // Customer segment
  if (/elderly\s+customer/i.test(clause)) {
    return { fact: "event.customer.segment", op: "eq", value: "ELDERLY" };
  }
  if (/student/i.test(clause)) {
    return { fact: "event.customer.segment", op: "eq", value: "STUDENT" };
  }

  // Small card testing
  if (/card\s+payments?.*100/i.test(clause)) {
    const cmp = extractComparison(clause.replace(/at\s+most\s+100/i, ""));
    if (cmp) return { fact: "f.small_card_10m", op: cmp.op, value: cmp.value };
  }

  // Senders to same payee
  if (/different\s+accounts?\s+sent.*15\s+minutes/i.test(clause)) {
    const cmp = extractComparison(clause);
    if (cmp) return { fact: "f.senders_15m", op: cmp.op, value: cmp.value };
  }

  return null;
}

function parseConditionText(condText: string): Condition | null {
  let text = condText.trim();
  text = text.replace(/^(?:if|when)\s+/i, "").trim();
  text = text
    .replace(/^(?:three|two|four|five)\s+things\s+come\s+together:\s*/i, "")
    .trim();

  // Handle "either X or Y" without breaking on "or more" / "or less"
  const eitherMatch =
    /^(.*?)(?:,\s*and\s+(?:on\s+top\s+of\s+both\s+of\s+those\s+)?)?either\s+([\s\S]+?)\s+or\s+(?!more\b|less\b)([\s\S]+)$/i.exec(
      text,
    );
  if (eitherMatch) {
    const prefixPart = eitherMatch[1]?.trim() ?? "";
    const orLeft = eitherMatch[2]?.trim() ?? "";
    const orRight = eitherMatch[3]?.trim() ?? "";

    const leftCond = parseSingleClause(orLeft);
    const rightCond = parseSingleClause(orRight);
    if (!leftCond || !rightCond) return null;

    const anyNode: Condition = { any: [leftCond, rightCond] };
    if (!prefixPart) return anyNode;

    const prefixParts = prefixPart
      .split(/,\s*(?:and\s+)?|\s+and\s+/i)
      .map((s) => s.trim())
      .filter(Boolean);

    const children: Condition[] = [];
    for (const part of prefixParts) {
      const parsed = parseSingleClause(part);
      if (!parsed) return null;
      children.push(parsed);
    }
    children.push(anyNode);
    return { all: children };
  }

  // Split top-level "and" clauses
  const parts = text
    .split(/,\s*(?:and\s+)?|\s+and\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;
  const children: Condition[] = [];
  for (const part of parts) {
    const parsed = parseSingleClause(part);
    if (!parsed) return null;
    children.push(parsed);
  }

  return children.length === 1 ? children[0]! : { all: children };
}

function fallbackCompileRule(text: string): RuleFragment | null {
  let decision: RuleDecision | null = null;
  if (/\bdecline\s+it\b/i.test(text)) decision = "DECLINE";
  else if (/\bhold\s+it\b/i.test(text)) decision = "HOLD";
  else if (/\bapprove\s+it\b/i.test(text)) decision = "APPROVE";
  if (!decision) return null;

  let reason: RuleReason = "NONE";
  if (/account\s+takeover/i.test(text)) reason = "ACCOUNT_TAKEOVER";
  else if (/mule\s+activity/i.test(text)) reason = "MULE_ACTIVITY";
  else if (/social\s+engineering\s+scam/i.test(text))
    reason = "SOCIAL_ENGINEERING_SCAM";
  else if (/card\s+testing/i.test(text)) reason = "CARD_TESTING";
  else if (/dormant\s+reactivation/i.test(text))
    reason = "DORMANT_REACTIVATION";

  const freeze =
    decision === "DECLINE" && /\bfreeze\s+the\s+account\b/i.test(text);
  const stop = /don['’]?t\s+check\s+any\s+further\s+rules/i.test(text);

  let condText = text;
  const ifThenMatch =
    /^(?:if|when)\s+([\s\S]*?)(?:,\s*then\s+(?:decline|hold|approve)\s+it[\s\S]*|,\s*(?:decline|hold|approve)\s+it[\s\S]*)$/i.exec(
      text,
    );
  if (ifThenMatch?.[1]) {
    condText = ifThenMatch[1];
  } else {
    const outcomeFirstMatch =
      /^(?:decline|hold|approve)\s+it[\s\S]*?\b(?:when|if)\s+([\s\S]*?)\.\s*(?:once\s+that\s+matches|and\s+(?:don['’]?t|keep))[\s\S]*$/i.exec(
        text,
      );
    if (outcomeFirstMatch?.[1]) {
      condText = outcomeFirstMatch[1];
    }
  }

  const when = parseConditionText(condText);
  if (!when) return null;

  return {
    when,
    then: { decision, reason, freeze },
    stop,
  };
}

/* ------------------------------------------------------------------------- */
/* Gemini API Compiler                                                       */
/* ------------------------------------------------------------------------- */

let cachedClient: GoogleGenAI | undefined;
let cachedApiKey: string | undefined;

function getClient(apiKey: string): GoogleGenAI {
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      vertexai: apiKey.startsWith("AQ."),
      apiKey,
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return Promise.reject(new Error("Compilation budget exhausted"));
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Gemini timed out after ${ms} ms`)),
      ms,
    );
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function parseJsonResponse(raw: string): unknown {
  let text = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced?.[1]) text = fenced[1].trim();

  try {
    return JSON.parse(text) as unknown;
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1)) as unknown;
    }
    throw new Error("Gemini response was not valid JSON");
  }
}

async function runAttempt(
  client: GoogleGenAI,
  model: string,
  text: string,
  timeoutMs: number,
): Promise<RuleFragment> {
  const response = await withDeadline(
    client.models.generateContent({
      model,
      contents: JSON.stringify({ rules: [{ index: 0, text }] }),
      config: {
        systemInstruction: SYSTEM_PROMPT,
        temperature: 0,
        responseMimeType: "application/json",
        maxOutputTokens: 2_048,
      },
    }),
    timeoutMs,
  );

  const raw = response.text;
  if (!raw) throw new Error("Gemini returned an empty response");

  const fragment = validateBatchResponse(parseJsonResponse(raw), 1)[0];
  if (!fragment) throw new Error("Gemini returned an incomplete response");
  return fragment;
}

async function compileOne(
  client: GoogleGenAI | null,
  text: string,
  deadline: number,
): Promise<RuleFragment> {
  if (client) {
    const remaining = deadline - Date.now();
    if (remaining > 400) {
      try {
        return await runAttempt(
          client,
          PRIMARY_MODEL,
          text,
          Math.min(ATTEMPT_TIMEOUT_MS, remaining),
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.warn(
          `[ruleCompiler] Gemini failed, using fallback parser: ${msg}`,
        );
      }
    }
  }

  const parsed = fallbackCompileRule(text);
  if (parsed) {
    return parsed;
  }

  throw new CompilationError("Could not produce a valid compiled rule");
}

async function compileTexts(
  texts: string[],
  hardDeadline?: number,
): Promise<RuleFragment[]> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const client = apiKey ? getClient(apiKey) : null;
  const deadline = Math.min(
    hardDeadline ?? Number.POSITIVE_INFINITY,
    Date.now() + COMPILE_BUDGET_MS,
  );

  const results = new Array<RuleFragment>(texts.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= texts.length) return;

      const text = texts[index];
      if (text === undefined) throw new CompilationError("Missing rule text");
      results[index] = await compileOne(client, text, deadline);
    }
  };

  const workers = Array.from(
    { length: Math.min(COMPILE_CONCURRENCY, texts.length) },
    () => worker(),
  );
  await Promise.all(workers);

  return results;
}

export async function prewarmCompiler(): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return;

  const client = getClient(apiKey);
  try {
    await withDeadline(
      client.models.generateContent({
        model: PRIMARY_MODEL,
        contents: '{"rules":[]}',
        config: {
          systemInstruction: SYSTEM_PROMPT,
          temperature: 0,
          responseMimeType: "application/json",
          maxOutputTokens: 32,
        },
      }),
      3_000,
    );
    console.log(`[ruleCompiler] prewarm succeeded with model ${PRIMARY_MODEL}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(
      `[ruleCompiler] prewarm skipped (fallback parser active): ${msg}`,
    );
  }
}

/* ------------------------------------------------------------------------- */
/* AST validation                                                            */
/* ------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (isRecord(value)) return Object.values(value).every(isJsonValue);
  return false;
}

function assertJsonValue(value: unknown): asserts value is JsonValue {
  if (!isJsonValue(value)) {
    throw new Error("Rule value is not valid JSON");
  }
}

function validateConditionValue(op: ComparisonOperator, value: unknown): void {
  switch (op) {
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw new Error(`Operator ${op} requires a whole-number value`);
      }
      return;

    case "in":
    case "not_in":
      if (!Array.isArray(value)) {
        throw new Error(`Operator ${op} requires an array value`);
      }
      for (const item of value) assertJsonValue(item);
      return;

    case "contains_any":
      if (
        !Array.isArray(value) ||
        !value.every((item) => typeof item === "string")
      ) {
        throw new Error("Operator contains_any requires an array of strings");
      }
      return;

    case "eq":
    case "neq":
      assertJsonValue(value);
      return;
  }
}

function validateCondition(value: unknown, depth: number): Condition {
  if (depth > 8) throw new Error("Compiled condition is nested too deeply");
  if (!isRecord(value)) throw new Error("Condition must be an object");

  const hasAll = Object.hasOwn(value, "all");
  const hasAny = Object.hasOwn(value, "any");
  const hasNot = Object.hasOwn(value, "not");
  const hasFact = Object.hasOwn(value, "fact");
  const hasOp = Object.hasOwn(value, "op");
  const variantCount = [hasAll, hasAny, hasNot, hasFact || hasOp].filter(
    Boolean,
  ).length;

  if (variantCount !== 1) {
    throw new Error("Condition must be exactly one of all, any, not or a leaf");
  }

  if (hasAll) {
    if (!Array.isArray(value.all)) throw new Error("all must be an array");
    return {
      all: value.all.map((child) => validateCondition(child, depth + 1)),
    };
  }

  if (hasAny) {
    if (!Array.isArray(value.any)) throw new Error("any must be an array");
    return {
      any: value.any.map((child) => validateCondition(child, depth + 1)),
    };
  }

  if (hasNot) {
    return { not: validateCondition(value.not, depth + 1) };
  }

  if (!hasFact || !hasOp) {
    throw new Error("Leaf condition must have both fact and op");
  }

  const fact = value.fact;
  if (typeof fact !== "string" || fact.length === 0) {
    throw new Error("Leaf condition fact must be a non-empty string");
  }

  const op = value.op;
  if (typeof op !== "string" || !OPERATOR_SET.has(op)) {
    throw new Error(`Unknown operator: ${String(op)}`);
  }

  if (op === "is_missing") {
    return { fact, op: "is_missing" };
  }

  if (!Object.hasOwn(value, "value")) {
    throw new Error(`Operator ${op} requires a value`);
  }

  validateConditionValue(op as ComparisonOperator, value.value);
  return {
    fact,
    op: op as ComparisonOperator,
    value: value.value as JsonValue,
  };
}

function validateOutcome(value: unknown): RuleOutcome {
  if (!isRecord(value)) throw new Error("then must be an object");

  const decision = value.decision;
  if (typeof decision !== "string" || !RULE_DECISION_SET.has(decision)) {
    throw new Error(`Invalid decision: ${String(decision)}`);
  }

  const reason = value.reason;
  if (typeof reason !== "string" || !RULE_REASON_SET.has(reason)) {
    throw new Error(`Invalid reason: ${String(reason)}`);
  }

  let freeze = false;
  if (value.freeze !== undefined) {
    if (typeof value.freeze !== "boolean")
      throw new Error("then.freeze must be a boolean");
    freeze = value.freeze;
  }

  if (decision !== "DECLINE" && freeze) {
    throw new Error("Only DECLINE rules may set freeze");
  }

  return {
    decision: decision as RuleDecision,
    reason: reason as RuleReason,
    freeze,
  };
}

function validateFragment(value: unknown): RuleFragment {
  if (!isRecord(value)) throw new Error("Compiled rule must be an object");
  if (!Object.hasOwn(value, "when"))
    throw new Error("Compiled rule is missing when");
  if (!Object.hasOwn(value, "then"))
    throw new Error("Compiled rule is missing then");
  if (typeof value.stop !== "boolean")
    throw new Error("Compiled rule stop must be a boolean");

  return {
    when: validateCondition(value.when, 0),
    then: validateOutcome(value.then),
    stop: value.stop,
  };
}

function validateBatchResponse(
  value: unknown,
  expectedCount: number,
): RuleFragment[] {
  const entries = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.rules)
      ? value.rules
      : undefined;

  if (!entries) throw new Error("Gemini response must contain a rules array");

  const byIndex = new Map<number, RuleFragment>();

  for (const entry of entries) {
    if (!isRecord(entry))
      throw new Error("Each compiled rule must be an object");

    const index = entry.index;
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= expectedCount
    ) {
      throw new Error(`Invalid rule index: ${String(index)}`);
    }
    if (byIndex.has(index)) throw new Error(`Duplicate rule index: ${index}`);

    byIndex.set(index, validateFragment(entry));
  }

  if (byIndex.size !== expectedCount) {
    throw new Error(
      `Expected ${expectedCount} compiled rules, got ${byIndex.size}`,
    );
  }

  const fragments: RuleFragment[] = [];
  for (let index = 0; index < expectedCount; index += 1) {
    const fragment = byIndex.get(index);
    if (!fragment) throw new Error(`Missing compiled rule at index ${index}`);
    fragments.push(fragment);
  }
  return fragments;
}

/* ------------------------------------------------------------------------- */
/* Ruleset compilation and cache                                             */
/* ------------------------------------------------------------------------- */

const fragmentCache = new Map<string, RuleFragment>();

export function clearRuleCache(): void {
  fragmentCache.clear();
}

function cacheFragment(text: string, fragment: RuleFragment): void {
  if (fragmentCache.size >= CACHE_LIMIT && !fragmentCache.has(text)) {
    const oldest = fragmentCache.keys().next().value;
    if (oldest !== undefined) fragmentCache.delete(oldest);
  }
  fragmentCache.set(text, fragment);
}

function inspectRuleset(ruleset: Ruleset): {
  version: string;
  fallback: RuleDefault;
  enabledRules: RuleDefinition[];
} {
  const raw: unknown = ruleset;
  if (!isRecord(raw)) throw new CompilationError("Ruleset must be an object");

  const version = raw.version;
  if (typeof version !== "string") {
    throw new CompilationError("Ruleset version must be a string");
  }

  if (!isRecord(raw.default)) {
    throw new CompilationError("Ruleset default must be an object");
  }
  const decision = raw.default.decision;
  const reason = raw.default.reason;
  if (typeof decision !== "string" || !RULE_DECISION_SET.has(decision)) {
    throw new CompilationError("Ruleset default decision is invalid");
  }
  if (typeof reason !== "string" || !RULE_REASON_SET.has(reason)) {
    throw new CompilationError("Ruleset default reason is invalid");
  }

  if (!Array.isArray(raw.rules)) {
    throw new CompilationError("Ruleset rules must be an array");
  }

  const enabledRules: RuleDefinition[] = [];

  for (const value of raw.rules) {
    if (!isRecord(value))
      throw new CompilationError("Each rule must be an object");

    const id = value.id;
    const priority = value.priority;
    const enabled = value.enabled;
    const text = value.text;

    if (typeof id !== "string")
      throw new CompilationError("Rule id must be a string");
    if (typeof priority !== "number" || !Number.isInteger(priority)) {
      throw new CompilationError("Rule priority must be an integer");
    }
    if (typeof enabled !== "boolean")
      throw new CompilationError("Rule enabled must be a boolean");
    if (typeof text !== "string")
      throw new CompilationError("Rule text must be a string");

    if (enabled) {
      enabledRules.push({ id, priority, enabled, text });
    }
  }

  return {
    version,
    fallback: {
      decision: decision as RuleDecision,
      reason: reason as RuleReason,
    },
    enabledRules,
  };
}

function compareByCodePoint(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const leftPoint = left[index]?.codePointAt(0) ?? 0;
    const rightPoint = right[index]?.codePointAt(0) ?? 0;
    if (leftPoint !== rightPoint) return leftPoint - rightPoint;
  }

  return left.length - right.length;
}

function compareCompiledRules(a: CompiledRule, b: CompiledRule): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  return compareByCodePoint(a.id, b.id);
}

export async function compileRuleset(
  ruleset: Ruleset,
  options?: { deadline?: number },
): Promise<CompiledRuleset> {
  const { version, fallback, enabledRules } = inspectRuleset(ruleset);

  const missingTexts: string[] = [];
  const queued = new Set<string>();

  for (const rule of enabledRules) {
    if (!fragmentCache.has(rule.text) && !queued.has(rule.text)) {
      queued.add(rule.text);
      missingTexts.push(rule.text);
    }
  }

  if (missingTexts.length > 0) {
    const fragments = await compileTexts(missingTexts, options?.deadline);
    for (let index = 0; index < missingTexts.length; index += 1) {
      const text = missingTexts[index];
      const fragment = fragments[index];
      if (text === undefined || !fragment) {
        throw new CompilationError("Could not produce a valid compiled rule");
      }
      cacheFragment(text, fragment);
    }
  }

  const rules: CompiledRule[] = enabledRules.map((rule) => {
    const fragment = fragmentCache.get(rule.text);
    if (!fragment) {
      throw new CompilationError(`No compiled form for rule ${rule.id}`);
    }
    return {
      id: rule.id,
      priority: rule.priority,
      when: fragment.when,
      then: { ...fragment.then },
      stop: fragment.stop,
    };
  });

  rules.sort(compareCompiledRules);

  return {
    version,
    default: fallback,
    rules,
  };
}
