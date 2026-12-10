import "dotenv/config";
import express from "express";
import { prewarmCompiler } from "./ruleCompiler.js";
import { handleDecide } from "./sequencer.js";
import { parseDecideBody } from "./validation.js";

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Read raw text so malformed JSON returns exact 400 {"error":"MALFORMED_JSON"}
app.use(express.text({ type: "*/*", limit: "2mb" }));

app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});

app.post("/decide", async (req, res) => {
  try {
    const raw = typeof req.body === "string" ? req.body : "";
    const parsed = parseDecideBody(raw);
    if (!parsed.ok) {
      res.status(parsed.status).json({ error: parsed.error });
      return;
    }

    const result = await handleDecide(parsed.value);
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error("[server] unexpected error:", err);
    res.status(500).json({ error: "INTERNAL_ERROR" });
  }
});

app.listen(PORT, () => {
  console.log(`Night Watch server listening on port ${PORT}`);
  void prewarmCompiler();
});
