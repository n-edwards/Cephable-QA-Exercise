# cephable-qa-exercise.

Demo video:
https://youtu.be/N4GLXwQ4g1E

A black-box QA harness for **Cephable** (Electron, Windows) — the on-device AI
assistant. It launches the real installed app, drives its OpenAI-compatible
automation API, and evaluates the on-device model it ships. No source code,
no mocks, no cloud.

Three layers, three stories:

1. **The real UI works** — fast boot, no console errors, dashboard, the
   always-on-top Panel, Settings, accessibility.
2. **The agent is driveable over HTTP** — Cephable ships an "Automate" server
   (port 4317); the harness enables it via the app's own IPC and drives `/v1`.
3. **On-device AI is evaluable** — the same llama.cpp binary + Gemma model the
   app uses, run standalone: speed, and repeat-run eval with rubrics.

## Quick start

```bash
npm install
# one-time: open Cephable and sign in (the harness reuses the app's session)
npm test                    # all suites (~4 min)
npm run test:ui             # UI + startup + privacy observer
npm run test:api            # Automate API + agent file actions + guardrail
npm run test:ai             # on-device AI (speed + flake report)
npm run test:a11y           # accessibility
npm run flake               # just the flake report (CSV)
npm run demo                # 10-test preview (UI + agent API), paced + opens report (~2.5 min)
```

`demo` runs the UI + Automate API suites — the core story, **paced for
recording** (set `DEMO_DELAY_MS=0` to speed it up). `npm test` also adds the
on-device AI evals and accessibility (13 tests total). First run is slow: the
app loads a ~5 GB model and warms it per suite. CSVs are written to
`test-results/` (`flake-report.csv`, `outbound-connections.csv`).

**Windows-only.** It targets Cephable for Windows (Squirrel layout, `win-*`
llama builds) and was verified only there. On other platforms every test skips
with an explicit notice rather than failing or pretending to run.

## Repo map

```
src/
  config.ts       path discovery: exe, userData, llama runtime, ports (env-overridable)
  launch-app.ts   Playwright Electron launch + Automate-server enable via IPC
  automate.ts     typed client for the /v1 API (health, models, tools, SSE chat)
  llm.ts          standalone llama-server harness (start / complete / perf)
tests/
  ui.spec.ts           startup, dashboard, Settings dialog, panel, privacy observer
  automate-api.spec.ts contracts, SSE chat, agent writes a file, policy guardrail
  on-device-ai.spec.ts model loads + perf, repeat-run flake report
  accessibility.spec.ts ARIA landmarks + keyboard navigation
docs/
  DETAILED.md     deep dive: concepts, per-test detail, findings, gotchas
```

## What's covered (12 tests)

| Test | Protects this user | Why it matters |
|---|---|---|
| Boot time + no console errors | "The app opens fast and clean" | Renderer-boot regression gate |
| Dashboard + sidebar navigation | "I can find my settings" | Router / shell regression |
| Settings is a modal dialog | "Settings open and close" | Real UI discovery (dialog, not page) |
| Always-on-top Panel exists | "My control center is reachable" | Core Cephable surface |
| Outbound-connection observer | "My data stays on device" | Privacy claim, observation-only |
| Automate server licensed + surface | "The agent can be integrated" | Contract: license, models, 54-tool catalog |
| SSE chat completion | "The local AI answers" | End-to-end on-device inference |
| Agent writes a file, verified | "My automations actually run" | The JD's headline scenario, safely |
| Policy guardrail rejects destructive ops | "The agent can't delete my files" | Safety behavior, verified |
| Model loads + tok/s + ttft | "It's fast enough to use" | Hardware profiling |
| Flake report (rubrics, pass rate) | "The AI is reliable enough to trust" | Non-deterministic output as a rate |
| ARIA + keyboard-only | "I can use it without a mouse" | Accessibility first-class |

When a prerequisite is missing (no app, no sign-in, no license, no model,
non-Windows) the affected suites **skip with a specific reason** — see the
troubleshooting section in `docs/DETAILED.md`.

## Findings worth mentioning

- **The app is deliberately driveable.** An OpenAI-compatible server on port
  4317, enabled by one IPC call; its license flag arrives over SignalR seconds
  after launch (the harness polls for it).
- **The agent really acts on the machine.** Through `/v1` it runs a server-side
  tool loop (`write_user_file`, `move_path`, …) — our test proves outcomes on
  disk.
- **Safety guardrails are real.** The default tool policy rejects destructive
  operations; the agent says so clearly. We test the refusal, not just happy
  paths.
- **Reasoning models need budget.** Gemma E4B thinks before answering; with
  `max_tokens` ≤256 the answer comes back empty. The app itself requests up to
  1792 tokens per turn — evals must too (see `DETAILED.md`).
- **We force dark mode.** The app's `system` theme follows
  `prefers-color-scheme`, which our debug flags flip to light; the harness
  emulates dark on every window (including the always-on-top Panel) so runs
  match the product's intended dark look.

## Where this could go (extras, not built)

- **Resource baseline** — CPU/RAM/GPU sampling during a run, CSV with a
  machine/app header for comparing power modes.
- Whisper STT evals with recorded/TTS audio fixtures (the app ships
  `whisper-server.exe` + a STT model).
- Cross-app UI automation (agent pastes into Notepad, verified via UIA) — needs
  focus control, risky on a live call.
- CPU vs CUDA vs Vulkan generation-speed comparison.
- Offline / blocked-network run and a soak/recovery loop.

## Interview walkthrough (5 minutes)

1. Show `npm test` boot: 3–4 s to dashboard, zero console errors, the Panel.
2. `automate-api`: the 54-tool catalog, a streamed LLM answer, then the **agent
   writing a real file** — verified on disk.
3. `on-device-ai`: tok/s, then the **flake report** — rubrics, pass rate,
   threshold. Mention the reasoning-budget finding.
4. `accessibility`: ARIA + keyboard-only.
5. Findings: driveable server, the guardrail, and tuning a rubric when a test
   failed because the *test* was wrong.

---

Deep dive (concepts, per-test detail, gotchas, mutation checks):
**[docs/DETAILED.md](docs/DETAILED.md)**
