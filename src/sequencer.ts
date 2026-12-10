import { processEvent } from "./engine.js";
import { compileRuleset } from "./ruleCompiler.js";
import { ERROR_STATUS } from "./types.js";
import type {
  AccountState,
  CompiledRuleset,
  ErrorCode,
  NightEvent,
  ProcessedEvent,
  SessionStartEvent,
  SessionState,
  StoredResponse,
} from "./types.js";
import { validateDecideRequest } from "./validation.js";

export interface HttpResult {
  status: number;
  body: StoredResponse;
}

interface PendingWaiter {
  event: NightEvent;
  promise: Promise<HttpResult>;
  resolve: (result: HttpResult) => void;
}

interface SessionRuntime {
  state: SessionState;
  lock: Promise<void>;
  waiters: Map<number, PendingWaiter>;
  gapTimer: NodeJS.Timeout | null;
  gapForSeq: number | null;
}

const sessions = new Map<string, SessionRuntime>();

function errResult(code: ErrorCode): HttpResult {
  return { status: ERROR_STATUS[code], body: { error: code } };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.hasOwn(recB, key) || !deepEqual(recA[key], recB[key]))
        return false;
    }
    return true;
  }
  return false;
}

function withSessionLock<T>(
  runtime: SessionRuntime,
  work: () => Promise<T>,
): Promise<T> {
  const previous = runtime.lock;
  let release!: () => void;
  runtime.lock = new Promise<void>((resolve) => {
    release = resolve;
  });

  return previous.then(async () => {
    try {
      return await work();
    } finally {
      release();
    }
  });
}

function clearGapTimer(runtime: SessionRuntime): void {
  if (runtime.gapTimer) {
    clearTimeout(runtime.gapTimer);
    runtime.gapTimer = null;
    runtime.gapForSeq = null;
    runtime.state.gapDeadlineAt = null;
  }
}

async function executeSingleEvent(
  state: SessionState,
  event: NightEvent,
): Promise<HttpResult> {
  const deadline = Date.now() + 7_000;

  if (event.type === "RULES_UPDATE") {
    try {
      const compiled = await compileRuleset(event.rules, { deadline });
      state.compiledRules = compiled;
      const body: StoredResponse = {
        decision: "ACK",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
      };
      const record: ProcessedEvent = {
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        event,
        response: body,
      };
      state.processed.set(event.seq, record);
      state.history.push(record);
      return { status: 200, body };
    } catch {
      const body: StoredResponse = { error: "COMPILATION_FAILED" };
      const record: ProcessedEvent = {
        seq: event.seq,
        ts: event.ts,
        type: event.type,
        event,
        response: body,
      };
      state.processed.set(event.seq, record);
      state.history.push(record);
      return { status: 422, body };
    }
  }

  const response = processEvent(state, event);

  if (event.type === "BENEFICIARY_ADD") {
    const key = `${event.customer.id}:${event.beneficiary.account_id}`;
    state.beneficiaryLinks.set(key, {
      customerId: event.customer.id,
      beneficiaryAccountId: event.beneficiary.account_id,
      seq: event.seq,
      ts: event.ts,
    });
  }

  const record: ProcessedEvent = {
    seq: event.seq,
    ts: event.ts,
    type: event.type,
    event,
    response,
  };
  state.processed.set(event.seq, record);
  state.history.push(record);

  return { status: 200, body: response };
}

function scheduleGapTimer(runtime: SessionRuntime): void {
  const { state, waiters } = runtime;
  if (waiters.size === 0) {
    clearGapTimer(runtime);
    return;
  }
  if (runtime.gapTimer && runtime.gapForSeq === state.nextSeq) {
    return;
  }

  clearGapTimer(runtime);
  const missingSeq = state.nextSeq;
  const timeoutMs = state.config.gap_timeout_ms;
  runtime.gapForSeq = missingSeq;
  state.gapDeadlineAt = Date.now() + timeoutMs;

  runtime.gapTimer = setTimeout(() => {
    void withSessionLock(runtime, async () => {
      if (runtime.state.nextSeq !== missingSeq || runtime.waiters.size === 0) {
        return;
      }
      clearGapTimer(runtime);

      // Skip missing slot(s) up to the lowest waiting seq.
      const lowestWaiting = Math.min(...runtime.waiters.keys());
      runtime.state.nextSeq = lowestWaiting;
      await drainPending(runtime);
    });
  }, timeoutMs);
}

async function drainPending(runtime: SessionRuntime): Promise<void> {
  const { state, waiters } = runtime;

  while (waiters.has(state.nextSeq)) {
    const seq = state.nextSeq;
    const waiter = waiters.get(seq)!;
    waiters.delete(seq);
    state.pending.delete(seq);

    const res = await executeSingleEvent(state, waiter.event);
    state.nextSeq = seq + 1;
    waiter.resolve(res);
  }

  if (waiters.size > 0) {
    scheduleGapTimer(runtime);
  } else {
    clearGapTimer(runtime);
  }
}

async function handleSessionStart(
  event: SessionStartEvent,
): Promise<HttpResult> {
  if (event.seq !== 1) {
    return errResult("INVALID_FIELD");
  }

  const existing = sessions.get(event.session_id);
  if (existing) {
    return withSessionLock(existing, async () => {
      const prev = existing.state.processed.get(1);
      if (prev) {
        if (deepEqual(prev.event, event)) {
          return {
            status: "error" in prev.response ? 422 : 200,
            body: prev.response,
          };
        }
        return errResult("PAYLOAD_MISMATCH");
      }
      return errResult("PAYLOAD_MISMATCH");
    });
  }

  const accounts = new Map<string, AccountState>();
  for (const acc of event.config.accounts) {
    accounts.set(acc.account_id, {
      accountId: acc.account_id,
      customerId: acc.customer_id,
      openingBalance: acc.balance,
      balance: acc.balance,
      heldAmount: 0,
      frozen: false,
    });
  }

  const state: SessionState = {
    sessionId: event.session_id,
    status: "active",
    config: event.config,
    compiledRules: null,
    accounts,
    nextSeq: 1,
    highestSeqSeen: 1,
    processed: new Map(),
    pending: new Map(),
    history: [],
    holds: new Map(),
    holdUsageByHour: new Map(),
    confirmedFraudPayees: new Set(),
    beneficiaryLinks: new Map(),
    gapDeadlineAt: null,
    lastDeliveryAtMs: Date.now(),
    endedAtMs: null,
  };

  const runtime: SessionRuntime = {
    state,
    lock: Promise.resolve(),
    waiters: new Map(),
    gapTimer: null,
    gapForSeq: null,
  };

  sessions.set(event.session_id, runtime);

  return withSessionLock(runtime, async () => {
    // Re-check in case of concurrent identical SESSION_START
    const already = state.processed.get(1);
    if (already) {
      if (deepEqual(already.event, event)) {
        return {
          status: "error" in already.response ? 422 : 200,
          body: already.response,
        };
      }
      return errResult("PAYLOAD_MISMATCH");
    }

    let compiled: CompiledRuleset | null = null;
    let status = 200;
    let body: StoredResponse = {
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    };

    try {
      compiled = await compileRuleset(event.config.rules, {
        deadline: Date.now() + 7_000,
      });
      state.compiledRules = compiled;
    } catch {
      status = 422;
      body = { error: "COMPILATION_FAILED" };
    }

    const record: ProcessedEvent = {
      seq: 1,
      ts: event.ts,
      type: "SESSION_START",
      event,
      response: body,
    };
    state.processed.set(1, record);
    state.history.push(record);
    state.nextSeq = 2;

    return { status, body };
  });
}

export async function handleDecide(parsedBody: unknown): Promise<HttpResult> {
  const validated = validateDecideRequest(
    parsedBody,
    (id) => sessions.get(id)?.state,
  );
  if (!validated.ok) {
    return { status: validated.status, body: { error: validated.error } };
  }

  const event = validated.value;

  if (event.type === "SESSION_START") {
    return handleSessionStart(event);
  }

  const runtime = sessions.get(event.session_id);
  if (!runtime) {
    return errResult("UNKNOWN_SESSION");
  }

  let waitPromise: Promise<HttpResult> | null = null;

  const immediate = await withSessionLock(
    runtime,
    async (): Promise<HttpResult | null> => {
      const { state, waiters } = runtime;
      state.lastDeliveryAtMs = Date.now();
      if (event.seq > state.highestSeqSeen) {
        state.highestSeqSeen = event.seq;
      }

      // 1. Already processed -> idempotency or PAYLOAD_MISMATCH
      const already = state.processed.get(event.seq);
      if (already) {
        if (deepEqual(already.event, event)) {
          return {
            status: "error" in already.response ? 422 : 200,
            body: already.response,
          };
        }
        return errResult("PAYLOAD_MISMATCH");
      }

      // 2. Currently waiting in out-of-order buffer
      const existingWaiter = waiters.get(event.seq);
      if (existingWaiter) {
        if (deepEqual(existingWaiter.event, event)) {
          waitPromise = existingWaiter.promise;
          return null;
        }
        return errResult("PAYLOAD_MISMATCH");
      }

      // 3. Past nextSeq without being processed -> skipped due to gap timeout
      if (event.seq < state.nextSeq) {
        return errResult("STALE_SEQ");
      }

      // 4. Exact next sequence in order
      if (event.seq === state.nextSeq) {
        clearGapTimer(runtime);
        const result = await executeSingleEvent(state, event);
        state.nextSeq = event.seq + 1;
        await drainPending(runtime);
        return result;
      }

      // 5. Out-of-order arrival (event.seq > state.nextSeq)
      let resolveWaiter!: (res: HttpResult) => void;
      const promise = new Promise<HttpResult>((resolve) => {
        resolveWaiter = resolve;
      });

      waiters.set(event.seq, { event, promise, resolve: resolveWaiter });
      state.pending.set(event.seq, { event, receivedAtMs: Date.now() });
      scheduleGapTimer(runtime);
      waitPromise = promise;
      return null;
    },
  );

  if (immediate !== null) {
    return immediate;
  }
  return waitPromise!;
}
