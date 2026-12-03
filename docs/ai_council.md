# AI Council — Multi-Agent Collaborative Intelligence System

**Integrated into:** Legal Metrology Packaged Commodities Compliance Checker (`backend/src/ai-council/`, `frontend/src/components/council/`)

AI Council transforms single-pass OCR/compliance evaluation into an auditable multi-agent debate across **five independent specialized agents** tailored to India's **Legal Metrology (Packaged Commodities) Rules, 2011** (including GSR 779(E) 2021, GSR 247(E) 2022, Rule 6, Rule 7 Table-I, Rule 23 advisory headspace screening, and the 2026 Jan Vishwas framework).

---

## 1. Architecture & Agents

| Agent ID | Name | Role | Focus in Legal Metrology |
|---|---|---|---|
| `primary_analyst` | Primary Legal Metrology Analyst | Primary Analyst | Extracts statutory patterns (MRP, Net Qty, Mfg Date, Exporter/Origin, Customer Care), evaluates rules, forms baseline decision. |
| `critical_reviewer` | Critical Compliance Reviewer | Critical Reviewer | Challenges assumptions, flags OCR blur/glare/low-confidence risks, panel-coverage gaps, optical scale absence, and prompt-injection attempts. |
| `alternative_perspective` | Alternative Interpretation Strategist | Alternative Perspective Agent | Examines Food/FSSAI Rule 6(1)(a) Explanation III exemptions, USP math cross-checks, imported/e-commerce origin triggers, and Rule 23 volumetric screening. |
| `evidence_validator` | Statutory Evidence & Rule Validator | Evidence and Validation Agent | Ground-truth verifier running `runComplianceCheck` against `DEFAULT_RULES`; downgrades unverified absent text under blur/single-panel conditions; never fabricates citations. |
| `final_decision_judge` | Final Adjudication Judge | Final Decision Judge | Reviews all rounds, resolved/rejected findings, objections, and revisions; overrules unsupported majority votes; returns `INCONCLUSIVE` when evidence is insufficient. |

---

## 2. Multi-Round Debate & Weighted Consensus

### Execution Modes (`CouncilMode`)
- **`QUICK`**: Runs `primary_analyst` Round 1 only (1 call) for baseline comparison.
- **`COUNCIL`** (default): Runs Round 1 (Independent Analysis, parallel) $\rightarrow$ Round 2 (Cross-Agent Criticism referencing `findingId`) $\rightarrow$ Round 3 (Revision & Defence) $\rightarrow$ Round 4 (Consensus Evaluation with early stop if `consensusScore >= consensusThreshold`) $\rightarrow$ Final Judge Adjudication.
- **`DEEP_ANALYSIS`**: Extends consensus with a conflict-reconciliation round whenever unresolved disagreements persist or consensus falls below threshold.

### Weighted Consensus Formula
Every Round 1–3 finding is scored and tracked in a finding ledger (`ACCEPTED`, `REJECTED`, `DISPUTED`, `REVISED`) using the following weights (`DEFAULT_EVALUATION_WEIGHTS`):
- **Evidence Quality**: `30%`
- **Logical Correctness**: `25%`
- **Completeness**: `20%`
- **Cross-Agent Validation**: `15%`
- **Relevance**: `10%`

---

## 3. Multi-Provider Configuration & Zero-Key Built-In Mode

All AI provider keys stay strictly server-side (`backend/src/config/env.js`) and are **never exposed to the browser**.

When `AI_PROVIDER="auto"` and no external key or Ollama URL is configured, `AIProviderManager` runs the built-in grounded **`neuro-symbolic`** compliance council (zero cost, deterministic statutory/CV/ML execution). External LLMs can be enabled globally or per agent:

| Variable | Default | Purpose |
|---|---|---|
| `AI_PROVIDER` | `auto` | `auto` \| `neuro-symbolic` \| `gemini` \| `openai` \| `anthropic` \| `groq` \| `ollama` |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | `""` / `gemini-2.5-flash` | Google Gemini REST adapter |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | `""` / `gpt-4o-mini` | OpenAI Chat Completions adapter |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | `""` / `claude-3-5-sonnet-latest` | Anthropic Messages API adapter |
| `GROQ_API_KEY` / `GROQ_MODEL` | `""` / `llama-3.3-70b-versatile` | Groq OpenAI-compatible adapter |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | `""` / `llama3.1` | Local Ollama instance (`http://localhost:11434`) |
| `AI_COUNCIL_MAX_ROUNDS` | `5` | Upper bound on debate rounds (`1..7`) |
| `AI_COUNCIL_CONSENSUS_THRESHOLD` | `0.75` | Early-stop agreement threshold (`0.5..0.99`) |
| `AI_COUNCIL_MAX_TOKENS_PER_AGENT` | `1400` | Per-call token cap |
| `AI_COUNCIL_TIMEOUT_MS` | `20000` | Per-call HTTP timeout (ms) |
| `AI_COUNCIL_MAX_RETRIES` | `1` | Retry budget per call |
| `AI_COUNCIL_MAX_API_CALLS` | `25` | Per-session API call cap |
| `AI_COUNCIL_MAX_COST_USD` | `0.50` | Per-session cost budget ceiling |

---

## 4. API Endpoints (`/api/v1/council`)

Rate-limited via `councilSessionLimiter` (`25` requests / minute on session creation & retry) and owner-isolated via SHA-256 `ownerIdHash` derived from `X-Council-Owner-Id` (or `?ownerId=` for SSE `EventSource`). Unauthorized access to another user's session returns `HTTP 403`.

- `GET /api/v1/council/providers` — Configured provider availability (public capability flags only; zero keys).
- `GET /api/v1/council/config` — Agent metadata, modes, default weights, and provider catalog.
- `POST /api/v1/council/sessions` — Launch async (`202` + `streamUrl`) or synchronous (`sync: true`, `200`) session; hydrates from active `inspectionId` if supplied.
- `GET /api/v1/council/sessions` — List recent sessions belonging to the caller.
- `GET /api/v1/council/sessions/:id` — Retrieve full session transcript, consensus ledger, comparison metrics, and final verdict.
- `GET /api/v1/council/sessions/:id/stream` — Server-Sent Events (`round_started`, `agent_started`, `agent_completed`, `agent_failed`, `critique_logged`, `consensus_updated`, `judge_verdict`, `session_completed`, `session_cancelled`, `session_failed`).
- `POST /api/v1/council/sessions/:id/cancel` — Cooperative cancellation via `AbortController`.
- `POST /api/v1/council/sessions/:id/retry` — Re-run a previous session with identical payload and config.

---

## 5. Database Schema

Defined in `backend/prisma/schema.prisma` and migrated in `backend/prisma/migrations/20261203000000_ai_council/migration.sql`:
- `ai_council_sessions` (`AiCouncilSession`)
- `ai_council_rounds` (`AiCouncilRound`)
- `ai_council_agent_responses` (`AiCouncilAgentResponse`)
- `ai_council_findings` (`AiCouncilFinding`)

When `DATABASE_URL` is configured, `CouncilSessionManager` writes through asynchronously to PostgreSQL while retaining bounded in-memory state (`maxSessions = 100`) so stateless deployments operate without crashing if Postgres is detached.

---

## 6. Security Controls

- **Prompt Injection Defense (`response-validator.js`)**: Untrusted OCR strings and user payloads are scanned (`detectPromptInjection`) and delimited as `<untrusted_ocr_data>` before passing to any LLM prompt.
- **Strict Structured JSON Output**: All external/local LLM responses are stripped of code fences, parsed, and validated with Zod (`AgentResponseSchema` / `JudgeVerdictSchema`). Malformed responses return explicit failure state without fabrication.
- **Owner Isolation**: Cross-owner read, stream, cancel, and retry requests are rejected with `403`.

---

## 7. Measured Benchmark: Single-Agent vs. AI Council

Measured locally by running `node --test backend/tests/council-eval.test.js` (`n=6` domain test scenarios including clear MRP violation, blurry low-confidence trap, single-panel missing manufacturer, imported missing origin, unreadable empty frame, and imperial unit `oz` breach):

| System | Exact Verdict Accuracy | Violation Precision | Violation Recall | Violation F1 | False Positives | False Negatives | Runtime (6 cases) |
|---|---|---|---|---|---|---|---|
| **Single-Agent Quick Baseline** (`primary_analyst` R1) | `66.7%` (`0.6667`) | `60.0%` (`0.60`) | `100.0%` (`1.00`) | `0.75` | `2` | `0` | `10 ms` |
| **Multi-Agent AI Council** (5 Agents + Debate) | `100.0%` (`1.00`) | `100.0%` (`1.00`) | `100.0%` (`1.00`) | `1.00` | `0` | `0` | `41 ms` |
