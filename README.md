# Night Watch — Real-Time Fraud Rule Engine API

A deterministic, real-time banking fraud rule engine and natural-language policy compiler built with **Node.js**, **TypeScript (ESM)**, **Express**, and **Google Gemini (`@google/genai`)**.

Night Watch compiles plain-English risk desk rules into a strictly typed Abstract Syntax Tree (AST), evaluates sliding-window behavioral features in Dhaka time (`UTC+06:00`), handles out-of-order event streams with per-session concurrency locks, and executes a 7-step banking decision pipeline.

---

## Architecture & Module Breakdown

```text
src/
├── index.ts          # Express HTTP server (GET /health, POST /decide) & raw JSON parser
├── validation.ts     # Pure schema, enum, timestamp, and account/session validation
├── sequencer.ts      # Per-session async mutex, out-of-order gap timer, & idempotency store
├── ruleCompiler.ts   # Gemini LLM rule-to-AST compiler, AST validator, cache, & fallback parser
├── features.ts       # Built-in facts & sliding-window f.* feature engine (UTC+06:00)
├── engine.ts         # Strict JSON AST evaluator & 7-step decision/ledger pipeline
└── types.ts          # Shared TypeScript definitions for events, AST, state, and errors
test_night0.ts        # End-to-end replay suite for sequential & out-of-order event waves
```
