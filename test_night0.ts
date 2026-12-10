import fs from "node:fs";

interface Delivery {
  wave: string;
  block?: number;
  event: Record<string, unknown>;
  status: number;
  body: Record<string, unknown>;
}

interface NightFixture {
  night: string;
  deliveries: Delivery[];
}

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";

const FALLBACK_FIXTURE: NightFixture = {
  night: "P-03",
  deliveries: [
    {
      event: {
        session_id: "S-014",
        seq: 1,
        received_at: "2026-12-10T22:30:00+06:00",
        ts: "2026-12-10T22:30:00+06:00",
        type: "SESSION_START",
        config: {
          night_start: "2026-12-10T22:30:00+06:00",
          night_end: "2026-12-11T04:00:00+06:00",
          hold_capacity_per_hour: 5,
          gap_timeout_ms: 1500,
          accounts: [
            {
              account_id: "A-113",
              customer_id: "C-113",
              balance: 80000,
            },
          ],
          rules: {
            version: "R-1",
            default: {
              decision: "APPROVE",
              reason: "NONE",
            },
            rules: [
              {
                id: "R-ATO-02",
                priority: 10,
                enabled: true,
                text: "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
              },
            ],
          },
        },
      },
      wave: "seq",
      status: 200,
      body: {
        decision: "ACK",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
      },
    },
    {
      event: {
        session_id: "S-014",
        seq: 2,
        received_at: "2026-12-10T22:40:02+06:00",
        ts: "2026-12-10T22:40:00+06:00",
        type: "LOGIN",
        customer: {
          id: "C-113",
          segment: "SALARIED",
          age_band: "26-35",
          avg_monthly_out: 30000,
          home_geo: "Rajshahi",
          account_age_days: 1460,
          last_active_days: 1,
        },
        device_id: "D-ff02",
        geo: "Dhaka",
        success: false,
      },
      wave: "seq",
      status: 200,
      body: {
        decision: "ACK",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
      },
    },
    {
      event: {
        session_id: "S-014",
        seq: 3,
        received_at: "2026-12-10T23:06:10+06:00",
        ts: "2026-12-10T23:03:00+06:00",
        type: "LOGIN",
        customer: {
          id: "C-113",
          segment: "SALARIED",
          age_band: "26-35",
          avg_monthly_out: 30000,
          home_geo: "Rajshahi",
          account_age_days: 1460,
          last_active_days: 1,
        },
        device_id: "D-ff02",
        geo: "Dhaka",
        success: false,
      },
      wave: "ooo",
      block: 0,
      status: 200,
      body: {
        decision: "ACK",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
      },
    },
    {
      event: {
        session_id: "S-014",
        seq: 4,
        received_at: "2026-12-10T23:05:04+06:00",
        ts: "2026-12-10T23:05:00+06:00",
        type: "SIM_SWAP",
        customer: {
          id: "C-113",
          segment: "SALARIED",
          age_band: "26-35",
          avg_monthly_out: 30000,
          home_geo: "Rajshahi",
          account_age_days: 1460,
          last_active_days: 1,
        },
      },
      wave: "ooo",
      block: 0,
      status: 200,
      body: {
        decision: "ACK",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
      },
    },
    {
      event: {
        session_id: "S-014",
        seq: 5,
        received_at: "2026-12-10T23:10:00+06:00",
        ts: "2026-12-10T23:10:00+06:00",
        type: "RULES_UPDATE",
        rules: {
          version: "R-2",
          default: {
            decision: "APPROVE",
            reason: "NONE",
          },
          rules: [
            {
              id: "R-ATO-02",
              priority: 10,
              enabled: true,
              text: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
            },
            {
              id: "R-ATO-03",
              priority: 20,
              enabled: true,
              text: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
            },
          ],
        },
      },
      wave: "seq",
      status: 200,
      body: {
        decision: "ACK",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
      },
    },
    {
      event: {
        session_id: "S-014",
        seq: 6,
        received_at: "2026-12-10T23:20:03+06:00",
        ts: "2026-12-10T23:20:00+06:00",
        type: "TRANSFER",
        customer: {
          id: "C-113",
          segment: "SALARIED",
          age_band: "26-35",
          avg_monthly_out: 30000,
          home_geo: "Rajshahi",
          account_age_days: 1460,
          last_active_days: 1,
        },
        account_id: "A-113",
        rail: "NPSB",
        device_id: "D-ff02",
        geo: "Dhaka",
        counterparty: {
          account_id: "X-771",
          bank: "Eastern Bank",
          name: "Rakib Traders",
          first_seen: null,
        },
        amount: 15000,
        memo: "invest bonus",
      },
      wave: "seq",
      status: 200,
      body: {
        decision: "HOLD",
        reason_codes: ["ACCOUNT_TAKEOVER"],
        matched_rules: ["R-ATO-03"],
        actions: [],
        balance_after: 65000,
        facts: {
          "f.mins_since_sim_swap": 15,
          "counterparty.is_new": true,
          "f.out_count_10m": 0,
          "f.failed_logins_45m": 2,
        },
      },
    },
    {
      event: {
        session_id: "S-014",
        seq: 7,
        received_at: "2026-12-10T23:30:00+06:00",
        ts: "2026-12-10T23:30:00+06:00",
        type: "SESSION_END",
      },
      wave: "seq",
      status: 200,
      body: {
        decision: "ACK",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
      },
    },
  ],
};

function loadFixture(): NightFixture {
  const candidates = [
    "./docs/Night_Watch_Night_0.json",
    "./docs/problem_set/Night_Watch_Night_0.json",
    "./Night_Watch_Night_0.json",
    "./problem_set/Night_Watch_Night_0.json",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, "utf8")) as NightFixture;
    }
  }
  return FALLBACK_FIXTURE;
}

const fixture = loadFixture();

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    const ka = Object.keys(ra);
    const kb = Object.keys(rb);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.hasOwn(rb, k) && deepEqual(ra[k], rb[k]));
  }
  return false;
}

async function sendDelivery(d: Delivery): Promise<void> {
  const res = await fetch(`${BASE_URL}/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(d.event),
  });
  const json = (await res.json()) as Record<string, unknown>;

  if (res.status !== d.status) {
    throw new Error(
      `seq ${d.event.seq}: expected status ${d.status}, got ${res.status} (${JSON.stringify(json)})`,
    );
  }

  const fields = [
    "decision",
    "reason_codes",
    "matched_rules",
    "actions",
    "balance_after",
    "facts",
  ] as const;
  for (const field of fields) {
    if (field in d.body && !deepEqual(json[field], d.body[field])) {
      throw new Error(
        `seq ${d.event.seq} mismatch on "${field}":\n  expected: ${JSON.stringify(d.body[field])}\n  actual:   ${JSON.stringify(json[field])}`,
      );
    }
  }
  console.log(`PASS seq=${d.event.seq} (${d.event.type}) -> ${json.decision}`);
}

async function run(): Promise<void> {
  const health = await fetch(`${BASE_URL}/health`);
  if (health.status !== 200) throw new Error("/health failed");
  console.log("PASS GET /health");

  let i = 0;
  while (i < fixture.deliveries.length) {
    const current = fixture.deliveries[i]!;
    if (current.wave === "ooo") {
      const waveBatch: Delivery[] = [];
      while (
        i < fixture.deliveries.length &&
        fixture.deliveries[i]!.wave === "ooo"
      ) {
        waveBatch.push(fixture.deliveries[i]!);
        i += 1;
      }
      await Promise.all(
        waveBatch.map(
          (item, idx) =>
            new Promise<void>((resolve, reject) => {
              setTimeout(() => {
                sendDelivery(item).then(resolve, reject);
              }, idx * 30);
            }),
        ),
      );
    } else {
      await sendDelivery(current);
      i += 1;
    }
  }

  console.log("\nALL NIGHT 0 CHECKS PASSED 100%!");
}

run().catch((err) => {
  console.error("\nTEST FAILED:", err);
  process.exit(1);
});
