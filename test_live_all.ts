const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const SESSION_ID = `S-LIVE-${Date.now()}`;

async function postRaw(rawBody: string) {
  const res = await fetch(`${BASE_URL}/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody,
  });
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

async function postJson(payload: Record<string, unknown>) {
  return postRaw(JSON.stringify(payload));
}

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`FAILED: ${msg}`);
  console.log(`PASS: ${msg}`);
}

async function run() {
  // 1. Health Check
  const h = await fetch(`${BASE_URL}/health`);
  assert(h.status === 200, "GET /health returns 200");

  // 2. Malformed JSON -> 400
  const badJson = await postRaw("{ bad json ");
  assert(
    badJson.status === 400 && badJson.json.error === "MALFORMED_JSON",
    "400 MALFORMED_JSON",
  );

  // 3. Unknown Session -> 400
  const noSession = await postJson({
    session_id: "S-NON-EXISTENT",
    seq: 1,
    type: "SESSION_END",
    ts: "2026-12-10T23:00:00+06:00",
    received_at: "2026-12-10T23:00:00+06:00",
  });
  assert(
    noSession.status === 400 && noSession.json.error === "UNKNOWN_SESSION",
    "400 UNKNOWN_SESSION",
  );

  // 4. SESSION_START with custom English rule (tests Gemini live compilation)
  const start = await postJson({
    session_id: SESSION_ID,
    seq: 1,
    type: "SESSION_START",
    ts: "2026-12-10T22:00:00+06:00",
    received_at: "2026-12-10T22:00:00+06:00",
    config: {
      night_start: "2026-12-10T22:00:00+06:00",
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: "A-900", customer_id: "C-900", balance: 50000 }],
      rules: {
        version: "R-TEST",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [
          {
            id: "R-FREEZE-TEST",
            priority: 1,
            enabled: true,
            text: "If the amount is more than 20000 Taka, decline it as mule activity and freeze the account, and don't check any further rules.",
          },
        ],
      },
    },
  });
  assert(
    start.status === 200 && start.json.decision === "ACK",
    "SESSION_START compiled rule -> 200 ACK",
  );

  // 5. Trigger DECLINE + FREEZE
  const transferPayload = {
    session_id: SESSION_ID,
    seq: 2,
    type: "TRANSFER",
    ts: "2026-12-10T22:05:00+06:00",
    received_at: "2026-12-10T22:05:00+06:00",
    customer: {
      id: "C-900",
      segment: "GENERAL",
      age_band: "26-35",
      account_age_days: 500,
      last_active_days: 1,
      avg_monthly_out: 20000,
      home_geo: "Dhaka",
    },
    account_id: "A-900",
    amount: 25000,
    rail: "NPSB",
    device_id: "D-1",
    geo: "Dhaka",
    counterparty: {
      account_id: "X-999",
      bank: "City Bank",
      name: "Test Payee",
      first_seen: null,
    },
  };
  const tx1 = await postJson(transferPayload);
  assert(
    tx1.status === 200 &&
      tx1.json.decision === "DECLINE" &&
      Array.isArray(tx1.json.actions) &&
      tx1.json.actions.length === 1,
    "TRANSFER > 20000 -> DECLINE with FREEZE action",
  );

  // 6. Idempotency (Exact duplicate replay)
  const dup = await postJson(transferPayload);
  assert(
    dup.status === 200 && dup.json.decision === "DECLINE",
    "Duplicate seq=2 -> Idempotent 200 replay",
  );

  // 7. Payload Mismatch -> 409
  const mismatch = await postJson({ ...transferPayload, amount: 1000 });
  assert(
    mismatch.status === 409 && mismatch.json.error === "PAYLOAD_MISMATCH",
    "Different payload on seq=2 -> 409 PAYLOAD_MISMATCH",
  );

  // 8. Account Frozen persistence check on next transaction
  const afterFreeze = await postJson({
    ...transferPayload,
    seq: 3,
    amount: 500,
  });
  assert(
    afterFreeze.status === 200 &&
      afterFreeze.json.decision === "DECLINE" &&
      Array.isArray(afterFreeze.json.reason_codes) &&
      afterFreeze.json.reason_codes[0] === "ACCOUNT_FROZEN",
    "Subsequent tx on frozen account -> DECLINE ACCOUNT_FROZEN",
  );

  console.log("\nALL LIVE EDGE-CASE TESTS PASSED 100%!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
