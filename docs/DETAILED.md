# Cephable QA Lab — detailed notes

This is the long version. The README is the elevator pitch; this document is the
owner's manual — concepts, per-test detail, findings, and gotchas. Read it in
whatever order you need.

---

## 1. Concepts in one table

| Concept | Plain-English meaning |
|---|---|
| **Playwright `_electron`** | A Playwright driver that launches a real Electron executable and lets tests click the UI *and* run code in the main process. |
| **IPC** | Renderer ↔ main-process messages. The harness calls `ipcRenderer.invoke('automate-http-server-set-enabled', true)` — the app's own call — to turn on the Automate server. |
| **OpenAI-compatible API** | `/v1/...` endpoints (`/health`, `/v1/models`, `/v1/chat/completions`) shaped like OpenAI's API: JSON bodies, Bearer auth, SSE streaming. |
| **SSE (Server-Sent Events)** | A stream of `data: {...}` lines over HTTP; the client accumulates deltas until |
| **llama.cpp** | The open-source C++ library for local LLMs. The app ships server builds (CUDA/Vulkan/CPU) plus the Gemma model; the AI tests run that same binary standalone. |
| **Eval / rubric** | How you verify non-deterministic model output — see §5. |
| **Contract test** | Checks an API's shape/status ("GET /x returns a list") to catch breaking changes. |
| **Guardrail** | A safety behavior in the product — here, the agent refuses destructive file operations by default. |
| **ARIA tree** | The accessibility representation of a page — landmarks (nav/main) and roles (button/heading), what screen readers see. |

## 2. How a test run works

1. Playwright launches the newest `app-*/Cephable.exe` (auto-discovered, or
   `CEPHABLE_EXE`), reusing the app's real userData so the signed-in session and
   downloaded models carry over.
2. It waits for the Workspace window, then enables the Automate server via the
   app's own IPC. The server's `isEmployeeAccess` license flag arrives over
   SignalR ~2 s after launch, so the launcher **polls** `get-state` until
   `licensed: true` (or gives up).
3. Each suite checks its own prereqs and **skips with a reason** when they're
   missing, so a machine without Cephable/sign-in/license/model (or not on
   Windows) produces an explained report instead of noise.

### When something's missing

| Missing prerequisite | Skip reason shown |
|---|---|
| Non-Windows platform | Windows-only harness: targets Cephable for Windows… not tested |
| App not installed / `CEPHABLE_EXE` unset | Cephable executable not found — set CEPHABLE_EXE |
| Not signed in | Workspace is showing the sign-in page… sign in once |
| Automate server not licensed | not licensed/enabled in this session — skipping |
| Gemma model not downloaded | llama-server + model not found on this machine |

One structural weakness to know: **skips can mask regressions.** If the Automate
IPC channel were renamed or session restore broke, suites would *skip* rather
than fail. Treat unexpected skips as failures to investigate.

## 3. Environment variables

```bash
CEPHABLE_EXE=...            # explicit path to app-*/Cephable.exe
CEPHABLE_USER_DATA=...      # app userData (session + models); default %APPDATA%\Cephable
CEPHABLE_AUTOMATE_PORT=...  # Automate HTTP port (default 4317)
CEPHABLE_LLAMA_PORT=...     # standalone llama-server port (default: auto)
FLAKE_SAMPLES=3             # samples per category in the flake report
FLAKE_THRESHOLD=0.8         # minimum overall pass rate (0..1)
STARTUP_TIMEOUT_MS=90000    # max boot time before the startup test fails
DEMO_DELAY_MS=1500          # optional pacing for a screen-recorded run (default 0)
```

## 4. Gotchas we hit (and solved)

- **`ELECTRON_RUN_AS_NODE=1`.** Some dev shells set it; it makes the Electron
  binary behave like plain Node and reject Chromium switches ("bad option",
  exit 9). The harness strips it from the launch env. The app is fine in normal
  use — it's only ever a property of the launching shell.
- **Single instance lock.** A second launch forwards args to the running copy
  and quits. The harness checks `tasklist` and errors with a clear message
  instead of hanging. Close any running Cephable first.
- **Session expiry / sign-out.** The renderer lands on `#/login`; without a
  token the main process never connects SignalR, so the license never lands and
  Automate reports unlicensed. Fix: sign in once. Reusing userData means a
  healthy session persists across every run.
- **Partial load before sign-in is normal.** Workers, SignalR, and the license
  boot independently of the user-facing sign-in, which is the last piece. So the
  app can look "half-loaded" until the session restores.
- **Model load memory.** The ~4.7 GB model is resident per suit; a leftover
  Cephable (or failed run) can exhaust VRAM and break the next load. Kill all
  Cephable processes between runs if you see odd failures.
- **Antivirus.** Scanning the model/install can slow first runs and occasionally
  cause "Unable to move the cache: Access is denied" Chromium warnings (we saw
  these from zombie processes, not AV — but AV is the usual suspect).
- **Offline machine.** The connection-observer test is observational: it writes a
  CSV and passes even with zero connections (flip a one-line assertion if you
  want it strict).
- **Boot timing on throttled hardware.** Battery/thermal/power-mode can push boot
  past the 90 s bound — raise `STARTUP_TIMEOUT_MS`.

### Theme: we force dark

The app's theme is `uiThemeType: "system"` → `prefers-color-scheme`. Windows is
in dark app mode, so a normal launch paints the app **dark**. But Chromium
debugging flags (Playwright's `--inspect=0 --remote-debugging-port=0`) make the
renderer resolve `prefers-color-scheme` to **light** (verified by pixel-sampling
both launch modes). The harness compensates two ways: `window.emulateMedia`
covers the Workspace, and a CDP `setEmulatedMedia` call from the main process
covers every other window (the always-on-top Panel isn't exposed by Playwright's
Electron driver, so it needs the main-process route). `--force-color-scheme=dark`
was tried and ignored by this build. Purely cosmetic — no test depends on it.

## 5. How to eval a model: rubrics, pass rates, thresholds

LLM output is non-deterministic; `expect(output).toBe("…")` is impossible. So:

1. **A rubric** is a criteria function for one output:

   ```ts
   rubric: (t) =>
     t.length >= 20 && t.length <= 340 &&        // sane length
     /offline|local|device|hardware|cloud/i.test(t)  // kept the meaning
   ```

   Keyword containment is a cheap, honest proxy for "meaning preserved"; the
   heavier alternative (an LLM-as-judge) was deliberately left out.

2. **A pass rate** aggregates a rubric over N samples (the flake report).
3. **A threshold** (default 80%) decides whether the aggregate is green.

### The tuning lessons (both real, from this project)

- **My rubric was wrong, not the model.** The `summarize` fixture capped length
  at 240; the model's perfectly good two-sentence summaries came out 247–279,
  so 3/3 "failed." Fix: raise the cap. The signal was the *cluster* — all three
  in a narrow band means tune the rubric, don't blame the model.
- **Reasoning models need budget.** Gemma E4B emits `reasoning_content` before
  answering. At `max_tokens` 128–256 the budget goes to thinking and `content`
  is **empty**; at ~1200 it answers. The app requests up to 1792 tokens per
  turn for the same reason. Evals must give budget **and** constrain output
  format, or they generate false failures.

## 6. Where the suite bites (mutation checks)

| Break this | Test that fails |
|---|---|
| Drop a rubric's `max_tokens` to ~128 | Flake report: empty outputs |
| Tighten a rubric cap below the model's output | Flake report: false-negative "failures" |
| Remove the `move_path` guardrail | Guardrail test: rename succeeds instead of being refused |
| Rename an Automate endpoint (e.g. `/v1/models`) | Contract test: 404 |
| Drop the `data:` prefix from SSE events | Chat test: no accumulated text |
| Add a `console.error` in the renderer | Startup test: console-error collection non-empty |
| Slow boot past `STARTUP_TIMEOUT_MS` | Startup test: time-to-ready bound |
| Remove the Panel's always-on-top flag | UI test: `alwaysOnTop` assertion |

## 7. Extra findings

- **License is a runtime signal, not a build property.** The same install
  logged `personal` then `isEmployeeAccess` across sessions. Tests must adapt
  (ours skip with a reason) — that's what QA against a licensed product needs.
- **The app ships its whole AI stack and logs its own perf telemetry**
  (`%APPDATA%\Cephable\storage\cache\perf\runs.jsonl`: tps, ttft, RSS,
  accelerator). We measured ~65–72 tok/s on an RTX 3070 via the same CUDA build
  the app uses — cross-checkable against its own recorded ~48–51 tok/s
  baseline.
- **Tool catalog.** `GET /v1/automate/tools` returns the agent's real 54-tool
  surface (`web_search`, `open_app`, `run_command`, `draft_email`,
  `request_user_input`, …). The agent runs tools server-side during a chat.

## 8. Files at a glance

```
src/config.ts        APP_EXE / USER_DATA discovery, llama runtime (CUDA→CPU),
                     ports, IS_WINDOWS
src/launch-app.ts    electron.launch, workspace-window finder, Env stripping,
                     license polling, Automate enable via IPC, skip flags
src/automate.ts      health / models / tools / SSE chat client
src/llm.ts           llama-server spawn, /health wait, chat completions
tests/ui.spec.ts         5 tests   startup smoke + UI + panel + privacy
tests/automate-api.spec.ts 4   contracts + SSE + agent file action + guardrail
tests/on-device-ai.spec.ts 2   load/perf + flake report
tests/accessibility.spec.ts 1   ARIA + keyboard navigation
```
