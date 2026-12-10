# Night Watch — Real-Time Fraud Rule Engine API

A deterministic, real-time banking fraud rule engine and natural-language policy compiler built with **Node.js**, **TypeScript (ESM)**, **Express**, and **Google Gemini (`@google/genai`)**.

Night Watch translates spoken-English risk desk rules into a strictly typed Abstract Syntax Tree (AST), evaluates sliding-window behavioral features anchored to Dhaka time (`UTC+06:00`), handles out-of-order concurrent event streams with per-session mutex locks, and executes a 7-step banking decision and ledger pipeline.

---

## Live Deployment

- **Base URL:** `https://night-watch-ruet-2k27-c87x.onrender.com`
- **Health Check:** `GET https://night-watch-ruet-2k27-c87x.onrender.com/health`
- **Decision Engine:** `POST https://night-watch-ruet-2k27-c87x.onrender.com/decide`

> **Note:** On Render's free tier, the service may spin down after 15 minutes of inactivity. The first request after idle may take ~30–50 seconds for cold start, after which responses execute in milliseconds.

---

## Architecture & Module Breakdown

```text
night-watch-ruet-2k27/
├── src/
│   ├── index.ts          # Express HTTP server (/health, /decide) & raw JSON body parser
│   ├── validation.ts     # Pure schema, enum, ISO-8601 timestamp, & account/session validation
│   ├── sequencer.ts      # Per-session async mutex, out-of-order gap timer, & idempotency store
│   ├── ruleCompiler.ts   # Gemini LLM rule-to-AST compiler, AST validator, cache, & fallback parser
│   ├── features.ts       # Built-in facts & sliding-window f.* feature engine (UTC+06:00)
│   ├── engine.ts         # Strict JSON AST evaluator & 7-step decision/ledger pipeline
│   └── types.ts          # Shared TypeScript definitions for events, AST, state, and errors
├── test_night0.ts        # Automated end-to-end replay test suite
├── package.json          # Dependencies and build/start scripts
├── tsconfig.json         # Strict TypeScript ESM compiler configuration
└── .env.example          # Environment variable template
```

### Core Engineering Highlights

1. **Natural-Language Rule Compilation (`src/ruleCompiler.ts`)**
   - Compiles plain-English fraud policies into validated JSON ASTs (`all`, `any`, `not`, and typed comparison leaves) via Gemini (`gemini-2.5-flash`) with strict schema checks.
   - Caches compiled rule fragments by exact rule text across `SESSION_START` and `RULES_UPDATE` to eliminate redundant LLM latency.
   - Includes a deterministic English rule parser fallback to guarantee continuous availability if external API quota or network latency spikes.

2. **Out-of-Order Sequencing & Concurrency (`src/sequencer.ts`)**
   - Serializes requests per `session_id` with an async mutex queue so concurrent waves never cause race conditions or double-spending.
   - Buffers out-of-order events (`seq > nextSeq`) up to `config.gap_timeout_ms`, advances cleanly over expired gaps, and rejects late arrivals with `409 STALE_SEQ`.
   - Enforces exact payload idempotency per `seq` (including `422 COMPILATION_FAILED` responses) and returns `409 PAYLOAD_MISMATCH` on conflicting replays.

3. **Sliding-Window Feature Engine (`src/features.ts`)**
   - Computes built-in facts (`account.balance`, `txn.hour`, `txn.geo_is_home`, `txn.amount_pct_of_monthly_avg`, `counterparty.*`) and `f.*` historical velocity/aggregation features over inclusive `[t - W, t]` windows.
   - Anchors clock hours, calendar day differences, and hourly hold quotas strictly to Dhaka time (`UTC+06:00`).
   - Returns only the built-in facts and `f.*` features referenced by enabled rules in the active ruleset.

4. **Deterministic 7-Step Decision Pipeline (`src/engine.ts`)**
   - Evaluates enabled rules in ascending `(priority, code-point id)` order with strict JSON type semantics (`neq` and `not_in` evaluate to `false` on missing facts) and `stop` flag support.
   - Executes the exact banking pipeline: **Money-In Credit → Frozen Check → Available Balance Check → Rule Engine → Dhaka Hourly Hold Capacity → Account Freeze Action → Ledger Settlement & Analyst Verdict Resolution**.

---

## Local Setup & Running

### 1. Prerequisites

- **Node.js** `v20+`
- **npm** `v10+`
- A valid **Gemini API Key**

### 2. Installation & Configuration

```bash
npm install
cp .env.example .env
```

Edit `.env` and add your credentials:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
PORT=3000
```

### 3. Build & Start

```bash
# Compile TypeScript to dist/
npm run build

# Start production server
npm start

# Or run in development mode with live reload
npm run dev
```

---

## How to Test the API

### 1. Automated End-to-End Test Suite (`test_night0.ts`)

Run the automated verification suite to test health checks, `SESSION_START` rule compilation, sequential events, concurrent out-of-order `[4, 3]` waves, dynamic `RULES_UPDATE`, fact extraction, and balance/hold accounting:

**Against Live Render Deployment (Windows PowerShell):**

```powershell
$env:BASE_URL="[https://night-watch-ruet-2k27-c87x.onrender.com](https://night-watch-ruet-2k27-c87x.onrender.com)"
npx tsx test_night0.ts
```

**Against Live Render Deployment (Linux / macOS Bash):**

```bash
BASE_URL="[https://night-watch-ruet-2k27-c87x.onrender.com](https://night-watch-ruet-2k27-c87x.onrender.com)" npx tsx test_night0.ts
```

**Against Local Server (`http://localhost:3000`):**

```bash
npx tsx test_night0.ts
```

Expected output:

```text
PASS GET /health
PASS seq=1 (SESSION_START) -> ACK
PASS seq=2 (LOGIN) -> ACK
PASS seq=3 (LOGIN) -> ACK
PASS seq=4 (SIM_SWAP) -> ACK
PASS seq=5 (RULES_UPDATE) -> ACK
PASS seq=6 (TRANSFER) -> HOLD
PASS seq=7 (SESSION_END) -> ACK

ALL NIGHT 0 CHECKS PASSED 100%!
```

---

### 2. What Must Be Tested (Verification Checklist)

When evaluating or testing this API, verify the following core behaviors:

| Category                  | Test Scenario                                                                                  | Expected Behavior                                                                                                                                      |
| :------------------------ | :--------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Health**                | `GET /health`                                                                                  | Returns `200 OK` with `{"status":"ok"}`.                                                                                                               |
| **Rule Compilation**      | `SESSION_START` & `RULES_UPDATE` with English rules                                            | Compiles enabled rules into validated ASTs (`200 ACK`), ignores disabled rules, returns `422 COMPILATION_FAILED` on uncompilable input.                |
| **Out-of-Order Waves**    | Send `seq: 4` then `seq: 3` concurrently                                                       | Holds `seq: 4` until `seq: 3` arrives (within `gap_timeout_ms`), processes `3` then `4` in exact sequence order.                                       |
| **Idempotency**           | Re-send identical event with same `(session_id, seq)`                                          | Replays the exact cached status and response body (`200` or `422`) without double-debiting balance.                                                    |
| **Conflict Detection**    | Re-send same `seq` with modified payload, or send skipped `seq` after gap timeout              | Returns `409 PAYLOAD_MISMATCH` or `409 STALE_SEQ`.                                                                                                     |
| **Feature & Fact Math**   | Velocity windows (`f.failed_logins_45m`, `f.out_count_10m`), `counterparty.is_new`, `txn.hour` | Computes inclusive `[t - W, t]` windows in `UTC+06:00` and includes only rule-referenced facts in response `facts`.                                    |
| **Account Freeze & Hold** | Rule triggers `DECLINE` with `freeze: true`, or `HOLD` up to `hold_capacity_per_hour`          | Emits `FREEZE` action, blocks subsequent debits with `DECLINE` (`ACCOUNT_FROZEN`), and escalates excess holds to `DECLINE` (`HOLD_CAPACITY_EXCEEDED`). |
| **Input Validation**      | Malformed JSON, missing fields, unknown enums, unknown `session_id` / `account_id`             | Returns `400` (`MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`).                              |

---

### 3. Manual API Testing (`curl` Examples)

#### Step A: Check Server Health

```bash
curl -i [https://night-watch-ruet-2k27-c87x.onrender.com/health](https://night-watch-ruet-2k27-c87x.onrender.com/health)
```

#### Step B: Initialize a Session (`SESSION_START`)

```bash
curl -X POST [https://night-watch-ruet-2k27-c87x.onrender.com/decide](https://night-watch-ruet-2k27-c87x.onrender.com/decide) \
  -H "Content-Type: application/json" \
  -d '{
    "session_id": "S-DEMO-01",
    "seq": 1,
    "type": "SESSION_START",
    "ts": "2026-12-10T22:00:00+06:00",
    "received_at": "2026-12-10T22:00:00+06:00",
    "config": {
      "night_start": "2026-12-10T22:00:00+06:00",
      "night_end": "2026-12-11T04:00:00+06:00",
      "hold_capacity_per_hour": 5,
      "gap_timeout_ms": 1500,
      "accounts": [
        { "account_id": "A-501", "customer_id": "C-501", "balance": 100000 }
      ],
      "rules": {
        "version": "R-DEMO-1",
        "default": { "decision": "APPROVE", "reason": "NONE" },
        "rules": [
          {
            "id": "R-HIGH-AMT",
            "priority": 10,
            "enabled": true,
            "text": "If the amount is more than 50000 Taka, decline it as mule activity and freeze the account, and don'\''t check any further rules."
          }
        ]
      }
    }
  }'
```

#### Step C: Send a Transaction (`TRANSFER` -> Triggers `DECLINE` + `FREEZE`)

```bash
curl -X POST [https://night-watch-ruet-2k27-c87x.onrender.com/decide](https://night-watch-ruet-2k27-c87x.onrender.com/decide) \
  -H "Content-Type: application/json" \
  -d '{
    "session_id": "S-DEMO-01",
    "seq": 2,
    "type": "TRANSFER",
    "ts": "2026-12-10T22:05:00+06:00",
    "received_at": "2026-12-10T22:05:00+06:00",
    "customer": {
      "id": "C-501",
      "segment": "GENERAL",
      "age_band": "26-35",
      "account_age_days": 400,
      "last_active_days": 1,
      "avg_monthly_out": 25000,
      "home_geo": "Dhaka"
    },
    "account_id": "A-501",
    "amount": 60000,
    "rail": "NPSB",
    "device_id": "D-101",
    "geo": "Dhaka",
    "counterparty": {
      "account_id": "X-888",
      "bank": "City Bank",
      "name": "Demo Traders",
      "first_seen": null
    }
  }'
```

#### Step D: Verify Frozen Account Persistence (`seq: 3`)

```bash
curl -X POST [https://night-watch-ruet-2k27-c87x.onrender.com/decide](https://night-watch-ruet-2k27-c87x.onrender.com/decide) \
  -H "Content-Type: application/json" \
  -d '{
    "session_id": "S-DEMO-01",
    "seq": 3,
    "type": "TRANSFER",
    "ts": "2026-12-10T22:06:00+06:00",
    "received_at": "2026-12-10T22:06:00+06:00",
    "customer": {
      "id": "C-501",
      "segment": "GENERAL",
      "age_band": "26-35",
      "account_age_days": 400,
      "last_active_days": 1,
      "avg_monthly_out": 25000,
      "home_geo": "Dhaka"
    },
    "account_id": "A-501",
    "amount": 500,
    "rail": "NPSB",
    "device_id": "D-101",
    "geo": "Dhaka",
    "counterparty": {
      "account_id": "X-888",
      "bank": "City Bank",
      "name": "Demo Traders",
      "first_seen": null
    }
  }'
```

Expected response: `200 OK` with `"decision": "DECLINE"` and `"reason_codes": ["ACCOUNT_FROZEN"]`.

#### Step E: Verify Error Handling (`409 PAYLOAD_MISMATCH`)

```bash
curl -i -X POST [https://night-watch-ruet-2k27-c87x.onrender.com/decide](https://night-watch-ruet-2k27-c87x.onrender.com/decide) \
  -H "Content-Type: application/json" \
  -d '{
    "session_id": "S-DEMO-01",
    "seq": 2,
    "type": "TRANSFER",
    "ts": "2026-12-10T22:05:00+06:00",
    "received_at": "2026-12-10T22:05:00+06:00",
    "customer": {
      "id": "C-501",
      "segment": "GENERAL",
      "age_band": "26-35",
      "account_age_days": 400,
      "last_active_days": 1,
      "avg_monthly_out": 25000,
      "home_geo": "Dhaka"
    },
    "account_id": "A-501",
    "amount": 1000,
    "rail": "NPSB",
    "device_id": "D-101",
    "geo": "Dhaka",
    "counterparty": {
      "account_id": "X-888",
      "bank": "City Bank",
      "name": "Demo Traders",
      "first_seen": null
    }
  }'
```

---

## Deployment Configuration (Render)

- **Environment:** Node
- **Build Command:** `npm install && npm run build`
- **Start Command:** `npm start`
- **Environment Variables:**
  - `GEMINI_API_KEY` — Google Gemini API key
  - `GEMINI_MODEL` — `gemini-2.5-flash`
