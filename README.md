# cephable-qa-lab

A black-box QA harness for **Cephable**, the on-device AI desktop app
(Electron, Windows). It launches the real installed app, drives its
OpenAI-compatible automation API, and evaluates the on-device AI model the app
ships — with no source code, no mocks, and no cloud dependencies.

> **What "black-box" means here:** the tests treat the app as an opaque thing to
> poke and observe. We never read or modify the app's source; we launch it, look
> at its windows, call its HTTP endpoints, and verify outcomes on disk. If the
> app's behavior changes, the tests tell us — that's the point.

Three things are covered, matching what the QA job description actually asks for:

1. **The real UI works** — startup speed, no console errors, Workspace, panel,
   navigation, accessibility.
2. **The agent is driveable over HTTP** — Cephable ships an OpenAI-compatible
   "Automate" server; we enable it through the app's own IPC and talk to `/v1`
   directly, including making the agent take real file actions.
3. **On-device AI is evaluable** — we run the app's own llama.cpp binary + Gemma
   model standalone, and measure model behavior (repeatability) and hardware
   speed (CPU/RAM/GPU).

---

## 1. Background: what you're actually testing

Cephable is an Electron desktop app. Electron apps are Chromium + Node bundled
into one executable, so they are made of:

- **A main process** (Node) — manages windows, OS integrations, and in this app
  the on-device AI servers.
- **Renderer processes** (Chromium) — the UI you see.
- **A preload/IPC bridge** — how the two talk.

What makes Cephable interesting for QA:

- **Everything runs on-device.** Speech-to-text (Whisper), text generation
  (llama.cpp + Gemma), voice commands, and a tool-using agent all run locally.
- **It ships its automation surface.** The app includes an HTTP server
  ("Automate", default port `4317`) that speaks the OpenAI-compatible API and
  exposes a 54-tool agent catalog (web_search, open_app, run_command,
  write_user_file, ...). That server is a first-class integration point —
  the same thing a partner or an MCP server would call.
- **Behavior is session-dependent.** Some features are gated by a license flag
  (`isEmployeeAccess`) delivered over SignalR seconds after launch, not baked
  into the build. Tests must adapt to whatever a machine's session grants.

### Concepts you'll meet in this repo

| Concept | What it is, in plain terms |
|---|---|
| **Playwright `_electron`** | Playwright has a driver that launches a real Electron executable and lets tests click around the UI *and* run code inside the main process. That's how the tests drive the actual app. |
| **IPC** | In-process messages between the renderer and main process. The harness uses `ipcRenderer.invoke('automate-http-server-set-enabled', true)` — the app's own IPC call — to turn on the Automate server, the same way its settings UI does. |
| **OpenAI-compatible API** | The `/v1/...` endpoints (`/health`, `/v1/models`, `/v1/chat/completions`) follow the same shapes as OpenAI's API: JSON bodies, Bearer token auth, Server-Sent-Events streaming. |
| **SSE (Server-Sent Events)** | A stream of `data: {...}` lines over HTTP — how streaming chat responses arrive. The client accumulates deltas until `[DONE]`. |
| **llama.cpp** | An open-source C++ library for running LLMs locally. The app ships builds of its server (`llama-server.exe`) for CUDA/Vulkan/CPU plus the Gemma model. The AI tests run that same binary standalone, so results are controlled and don't depend on the app UI. |
| **Eval / rubric** | See the section below — the way you verify non-deterministic model output. |
| **Contract test** | A test that just checks an API's shape and status codes (e.g. "GET /v1/models returns a list") to catch breaking changes in an interface partners depend on. |
| **Guardrail** | A safety behavior in the product (here: the agent refuses destructive file operations by default). Testing it means verifying the *refusal*, not the happy path. |
| **ARIA tree** | The accessibility representation of a web page — what screen readers see. "Landmarks" (nav/main) and roles (button/heading) are its building blocks. |

---

## 2. The short version: setup + run

**Prerequisites**

- **Windows-only.** This harness targets Cephable for Windows: the Squirrel
  install layout (`%LOCALAPPDATA%\enabled_play`) and the app's `win-*` llama.cpp
  builds are Windows-specific, and it was developed and verified only on
  Windows. On macOS/Linux every test **skips with an explicit notice** — it does
  not claim to run there, and behavior on other platforms is untested.
  (`CEPHABLE_EXE`/`CEPHABLE_USER_DATA` let you point at a non-default install
  *on Windows*; they are not a macOS support path.)
- Node 18+ (tested on Node 24), and Cephable installed via Squirrel. The
  harness finds the newest `app-*/Cephable.exe` automatically.
- The app must be **closed** before running (it enforces a single instance).
- One-time: open Cephable and **sign in**. The harness reuses the app's real
  userData, so the signed-in session carries into every test run. (Without a
  signed-in session the UI/API suites skip with an explanatory reason.)
- For the on-device AI suite, the Gemma model must be present in userData
  (`%APPDATA%\Cephable\storage\cache\gemma-4-E4B-it-Q4_K_M`). The app downloads
  it on first AI use. A CUDA build is preferred; CPU fallback is automatic.

### What "skip with a reason" means

Each suite checks its own prerequisites before doing anything and, when one is
missing, Playwright marks the tests **skipped** (not failed) with a specific
reason in the output — so a machine without Cephable, without a signed-in
session, without the AI model, or not on Windows produces a short, *explained*
report instead of silent nothing or a wall of failures:

| Missing prerequisite | Skip reason shown |
|---|---|
| Non-Windows platform | Windows-only harness: targets Cephable for Windows… not tested |
| App not installed / `CEPHABLE_EXE` unset | Cephable executable not found — set CEPHABLE_EXE |
| Not signed in | Workspace is showing the sign-in page… sign in once |
| Automate server not licensed | not licensed/enabled in this session — skipping |
| Gemma model not downloaded | llama-server + model not found on this machine |

**Install**

```bash
npm install
```

**Run everything**

```bash
npm test        # all 4 suites, single worker (~2 min once warm)
```

**Run one suite**

```bash
npm run test:ui    # startup smoke, dashboard, settings, panel, privacy observer
npm run test:api   # Automate HTTP API + agent file actions + policy guardrail
npm run test:ai    # on-device AI: sanity, perf, flake report, resource baseline
npm run test:a11y  # accessibility landmarks + keyboard navigation
npm run flake      # just the repeat-run flake report (CSV)
npm run baseline   # just the resource baseline (CSV)
npm run report     # open the HTML report from the last run
npm run demo       # everything, then open the HTML report
```

**What you get back**

- Console output per test (the interesting numbers are logged).
- An HTML report (`playwright-report/`).
- CSVs in `test-results/` — machine-comparable data:
  - `flake-report.csv` — per-sample pass/fail + timing for each eval category.
  - `perf-baseline.csv` — CPU/RAM/GPU + latency samples with a machine/app header.
  - `outbound-connections.csv` — the remote endpoints the app talked to.

**Why it's slow the first time:** the app loads a ~5 GB model (10–15 s) and
warms its prompt prefix before the first token; model loading happens again per
suite that uses it. Generous timeouts are baked into the slow tests.

---

## 3. Environment variables (all optional)

```bash
CEPHABLE_EXE=...            # explicit path to app-*/Cephable.exe
CEPHABLE_USER_DATA=...      # app userData folder (session + models)
CEPHABLE_AUTOMATE_PORT=...  # Automate HTTP port (default 4317)
CEPHABLE_LLAMA_PORT=...     # standalone llama-server port (default: auto)
FLAKE_SAMPLES=3             # samples per category in the flake report
FLAKE_THRESHOLD=0.8         # minimum overall pass rate (0..1)
STARTUP_TIMEOUT_MS=90000    # max time-to-ready before the startup test fails
```

---

## 4. Repo tour

```
src/
  config.ts         Path discovery: the app exe, userData, the llama runtime
                    (CUDA preferred, CPU fallback), ports. Every path is
                    env-overridable, which is what makes this portable.
  launch-app.ts     Playwright Electron launch + Automate-server enablement.
                    Strips ELECTRON_RUN_AS_NODE, waits for the Workspace window,
                    polls the license, returns { app, window, automate, signedIn }.
  automate.ts       A small typed client for the Automate /v1 API: health,
                    models, tools, tool policy, and SSE chat completions
                    (returns accumulated text + usage + ttft).
  llm.ts            Standalone llama-server harness: spawn the app's own binary
                    with the Gemma model, wait for /health, run completions,
                    expose the PID for resource sampling.
tests/
  ui.spec.ts           Startup smoke (time-to-ready, no console errors), dashboard,
                       settings-as-dialog, always-on-top panel (from main process),
                       outbound-connection observer.
  automate-api.spec.ts License/health/models/tools contracts, SSE chat completion,
                       agent writes a file (verified on disk), policy guardrail
                       + tools/policy API round-trip.
  on-device-ai.spec.ts Sanity, tokens/sec + ttft, repeat-run flake report (CSV),
                       resource baseline (CPU/RAM/GPU CSV).
  accessibility.spec.ts ARIA landmark/role inventory + keyboard-only navigation.
```

Each `src/` helper is ~100 lines or fewer and documented in-file; the tests are
the real documentation of what the app does.

---

## 5. The tests in detail (and the ideas behind them)

### `tests/ui.spec.ts` — the app as a desktop product

Launches the real exe via Playwright's `_electron`, reusing the app's own
userData so the session carries over.

- **launches to the Workspace dashboard quickly** — title, `#root`, sidebar
  labels; asserts **time-to-ready** (measured ~3.6 s on this machine) is under
  90 s. Protects against boot regressions.
- **starts up without renderer console or page errors** — subscribes to
  `console`/`pageerror` events during the run and asserts the workspace is
  clean. A "gate" test: if the renderer is noisy, fix that before anything else.
- **renderer runs with Node integration** — the shipped build has
  `nodeIntegration: true`; this asserts the architecture assumption the whole
  IPC-enablement trick depends on.
- **navigates to Settings and back** — Settings is a **modal dialog**, not a
  page (a real discovery: you must click its "Close" button; Escape doesn't
  dismiss it). Proves navigation + the dialog lifecycle.
- **the always-on-top Panel window exists** — Playwright's Electron driver only
  *tracks one* of the app's windows, so the test enumerates all windows from the
  main process (`BrowserWindow.getAllWindows()`) and asserts the always-on-top
  "Cephable Panel" exists next to the Workspace.
- **observes outbound connections (privacy)** — samples the app's TCP
  connections over ~10 s and writes the unique remote endpoints to a CSV.
  Cephable's whole pitch is "on-device, private," so this makes that claim
  testable: the observed endpoints were its own update/licensing/hub servers.
  Observation only — no firewall rules, no network blocking.

### `tests/automate-api.spec.ts` — the agent, driven over HTTP

This is the "integration partner" view. The server is enabled by calling the
app's own IPC, then everything is plain HTTP.

- **license state is reported by the app** — asserts the Automate server reports
  `licensed: true` (it requires `isEmployeeAccess`, which arrives over SignalR
  seconds after launch; the launcher polls for it).
- **`GET /health` / `GET /v1/models` / `GET /v1/automate/tools`** — contract
  tests. `/v1/automate/tools` prints the **54-tool agent catalog** — the actual
  capability surface (web_search, open_app, run_command, click_element,
  draft_email, request_user_input, ...).
- **`POST /v1/chat/completions` (SSE)** — streams a real on-device LLM answer
  and logs ttft/tok-s. First request pays model load + warmup.
- **the agent writes a file we can verify on disk** — asks the agent to create a
  file in a temp workspace with exact content, then the *test* verifies the file
  exists and matches. This is the JD's headline scenario — "an automation that
  does something real" — done safely (sandboxed temp dir) and verified by the
  outcome, not by hoping.
- **policy guardrail blocks destructive ops by default** — asks the agent to
  rename a file; the app's default tool policy refuses it with a clear message,
  and the test asserts both the refusal text and that the file was untouched.
- **tools/policy API accepts allow/deny and restores the default** — a fast
  contract check that `PUT/DELETE /v1/automate/tools/policy` round-trips
  (body is a flat `{ allow, deny }`). This is the opt-in path the guardrail
  test demonstrates you'd need.

### `tests/on-device-ai.spec.ts` — evaluating the model itself

Runs the app's own `llama-server.exe` + Gemma model standalone. Independent of
the app UI and of licensing.

- **model sanity** — a deterministic-format prompt ("count from 1 to 5") returns
  the expected tokens. Confirms the model loaded and answers.
- **hardware perf** — tokens/sec and time-to-first-token (~65–72 tok/s on an
  RTX 3070 via CUDA). Cross-checkable against the app's own telemetry
  (`%APPDATA%\Cephable\storage\cache\perf\runs.jsonl`).
- **flake report — repeat-run pass rate per category** — the eval demo (see
  below).
- **resource baseline** — samples llama-server CPU%, RAM, system free RAM, GPU
  util/mem (via `nvidia-smi`) and completion latency during a run, writing a CSV
  whose header records the machine (OS, CPU, GPU, RAM, app version, llama
  flavor) so runs on different power modes/hardware are directly comparable.

### `tests/accessibility.spec.ts`

- **ARIA landmark/role inventory** — counts nav/heading/button roles in the
  workspace (a proxy for a screen-reader-usable tree).
- **keyboard-only navigation** — Tab reaches interactive controls.

---

## 6. How to eval a model: rubrics, pass rates, thresholds

LLMs are non-deterministic: ask the same question twice and you get different
words. You can't assert `output === "expected text"`. So we evaluate like this:

1. **A rubric is a set of checkable criteria for one output** — in code, a
   function that returns true/false. For the summarize fixture:

   ```ts
   rubric: (t) =>
     t.length >= 20 &&                              // actually said something
     t.length <= 340 &&                             // not a rambling essay
     /offline|local|device|hardware|cloud/i.test(t) // kept the key meaning
   ```

   Keyword containment is a cheap, honest proxy for "preserved the meaning";
   the heavier alternative is an LLM-judge, which we deliberately left out.

2. **A pass rate** aggregates a rubric over many samples. The flake report runs
   each fixture N times (default 3), counts passes, and writes `flake-report.csv`.

3. **A threshold** (default 80%) decides whether the aggregate is green: the
   model can be reliable even if a single sample misses.

**The tuning lesson (a real one from this project):** the summarize rubric
originally capped length at 240 characters. The model's perfectly good
two-sentence summaries came out at 247–279, so all three samples "failed" — a
*false negative caused by a mis-calibrated criterion, not by the model*. The fix
was raising the cap to 340. The signal that told us this was the *rubric*, not
the model: all three outputs landed in a narrow band, and the other categories
passed. This "is my test wrong, or is the product wrong?" judgment is the core
skill the job is hiring for.

A second, related lesson: **reasoning models need budget.** Gemma 4 E4B emits an
internal `reasoning_content` before answering. With `max_tokens` at 128–256 the
whole budget goes to thinking and `content` comes back **empty**; at ~1200 it
answers. That's a config need, not a bug — the app itself requests up to 1792
tokens per turn and ships engineered prompts for exactly this reason. Evals must
give the model budget **and** constrain the output format, or they produce false
failures.

---

## 7. Findings about the app (things to mention in an interview)

- **The app is deliberately driveable.** It ships an OpenAI-compatible server on
  port 4317, and enabling it is one IPC call. Its `isEmployeeAccess` license
  flag arrives over SignalR ~2 s after launch, so the harness polls rather than
  assumes.
- **The agent really acts on the machine.** Through the API it runs a server-side
  tool loop (`write_user_file`, `move_path`, ...) — the file-action test proves
  outcomes on disk.
- **Safety guardrails are real and testable.** The default policy rejects
  destructive tools; `/v1/automate/tools/policy` opts in or restores defaults.
  Testing the *refusal* is more valuable than testing the happy path.
- **The app ships its entire AI stack on disk** (CUDA/Vulkan/CPU llama builds,
  the Gemma model, whisper) and logs its own perf telemetry — we cross-check our
  ~65 tok/s against its recorded ~48–51 tok/s baseline.
- **License is a runtime signal, not a build property** — the same install
  logged `personal` then `isEmployeeAccess` across sessions. Tests must adapt
  (ours skip with a reason).

---

## 8. Gotchas and troubleshooting

| Symptom | Cause / fix |
|---|---|
| `electron.launch: Process failed to launch` / `bad option` | `ELECTRON_RUN_AS_NODE=1` is set in the shell (it makes the Electron binary behave like plain Node). The harness strips it automatically; if you launch the app yourself from that shell, unset it first. |
| Test says "a Cephable instance is already running" | The app enforces a single instance. Close it, then rerun. |
| UI/API suites skip: "Workspace is showing the sign-in page" | The session expired or was signed out. Open the app, sign in once; the harness reuses that session from then on. |
| Automate API suite skips: "not licensed/enabled" | The account doesn't grant `isEmployeeAccess`, or the server didn't report licensed within the poll window. |
| On-device AI suite skips | The Gemma model isn't downloaded yet — use the app's AI features once, or drop the model into userData. |
| First run is slow | ~5 GB model load + prompt warmup per AI-using suite. It's a one-time-ish cost per run. |
| Startup test fails on a slow/throttled machine | Battery, thermal, or antivirus can slow the boot past the 90 s bound — raise `STARTUP_TIMEOUT_MS`. |
| "Access is denied" cache errors in the app log | Leftover processes holding the Chromium cache lock. Kill all Cephable processes, then rerun. |
| Connection observer captures nothing | Machine is offline. The test is observational on purpose; flip the commented-out assertion if you want it strict. |
| Flake report drops below threshold | A genuinely bad model run, or a rubric that's too strict for the current model — tune `FLAKE_THRESHOLD`/rubrics, and read `test-results/flake-report.csv` before blaming the model. |
| Agent file-action tests fail with "policy rejection" | That's the app's guardrail working; it's expected unless a policy was granted. |

### Known quirks (non-failures, but worth knowing)

- **Instrumentation flips the theme (light vs dark).** The app's theme is
  `uiThemeType: "system"`, resolved through the renderer's
  `prefers-color-scheme`. On this machine Windows is in dark mode, and a
  *normal* launch paints the app dark. But any launch with Chromium
  debugging flags — `--remote-debugging-port` or Playwright's
  `--inspect=0`/`--remote-debugging-port=0` — resolves the color scheme to
  **light** (verified by pixel-sampling both launch modes). Playwright's
  Electron driver requires those flags, so the harness *always* sees the app
  in light mode. Cosmetic only: no test asserts on colors or theme, and the
  `data-theme="dark"` attribute is set on `<html>` in both modes (the
  attribute and the painted palette are decoupled). If you ever screenshot the
  app for marketing, launch it without instrumentation.
- **Partial load before sign-in is normal.** The main process boots its workers,
  connects SignalR, and receives the license flag independently of the
  user-facing sign-in, which is the last piece to complete. So the app can look
  "half-loaded" (services up, UI on the sign-in page) until the session is
  restored — and app-dependent suites skip until then.

### Where the suite bites (how to prove the tests work)

A quick way to show the tests are real (and to practice reading failures):
break something and watch which test catches it. All reversible.

| Break this | Test that fails |
|---|---|
| Reduce a rubric's `max_tokens` to ~128 | Flake report: outputs come back empty (`content` is blank while reasoning eats the budget) |
| Tighten a rubric length cap below the model's natural output | Flake report: false-negative failures — the "my test is wrong" signal |
| Remove the `move_path` policy guardrail | Policy guardrail test: the agent's rename succeeds instead of being refused |
| Rename an Automate endpoint (e.g. `/v1/models` → `/v2/models`) | Contract tests: HTTP 404 |
| Drop the `data:` prefix from SSE events | Chat completion test: no accumulated text / timeout |
| Add a `console.error` in the renderer | Startup test: console-error collection non-empty |
| Slow the boot past `STARTUP_TIMEOUT_MS` | Startup test: time-to-ready bound |
| Remove the Panel window's always-on-top flag | UI test: `alwaysOnTop` assertion |

The one structural weakness to know about: **graceful skips can mask regressions.**
If the Automate IPC channel is renamed or the session restore breaks, the API/UI
suites *skip* rather than fail. A suite that silently skips is a regression in
disguise — when you see unexpected skips, treat them as failures to investigate.

---

## 9. Ideas left out (scope, not capability)

- **Whisper STT evals** with recorded/TTS audio fixtures — the app ships
  `whisper-server.exe` + `whisper-base-q5_1`; a natural next step for "voice."
- **Cross-app UI automation** (agent pastes into Notepad, verified via UIA) —
  needs focus control and can hijack input on a live call; the file-based agent
  actions cover the same story safely.
- **Panel-chat UI tests**, cross-app "Automatic Control Switching" checks.
- **CPU vs CUDA vs Vulkan generation-speed comparison** via `llama-bench`.
- **Offline/blocked-network run** — invasive (firewall/adapter); the connection
  observer covers the privacy angle without touching the network.
- **Soak/recovery loop + mid-task kill** — slow and stateful; good follow-up.

---

## 10. Interview walkthrough (10 minutes)

```bash
npm run demo          # everything + HTML report
```

1. **UI + startup (2 min)** — boot in ~3–4 s, zero console errors, dashboard,
   Settings-as-dialog, the always-on-top Panel, then the privacy observer.
2. **Automate API + agent actions (4 min)** — enable the server via the app's
   own IPC, show the 54-tool catalog, the streamed chat completion, then the
   agent writing a real file and the policy guardrail refusing a destructive op.
3. **On-device AI (3 min)** — the flake report (rubric + pass rate + threshold),
   the resource baseline CSV, and the tok/s number cross-checked against the
   app's own telemetry.
4. **Accessibility (1 min)** — ARIA landmarks + keyboard navigation.
5. **Findings** — the driveable server, the guardrail, the reasoning-model
   budget, and the "my rubric was wrong" tuning story.
