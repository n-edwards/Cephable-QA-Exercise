/**
 * Path resolution for the Cephable install and its on-device AI assets.
 *
 * Everything can be overridden with environment variables so the harness is
 * portable (CI, another machine, another app version):
 *   CEPHABLE_EXE            full path to the real Electron binary
 *   CEPHABLE_USER_DATA      the app's userData folder (session + models)
 *   CEPHABLE_AUTOMATE_PORT  the Automate HTTP server port (default 4317)
 *   CEPHABLE_LLAMA_PORT     port for the standalone llama-server (default auto)
 */
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

const env = (key: string, fallback: string): string => process.env[key]?.trim() || fallback;

/** Finds the newest `app-<version>/Cephable.exe` under the Squirrel install dir. */
function findAppExe(): string {
  const root = path.join(os.homedir(), 'AppData', 'Local', 'enabled_play');
  const fallback = path.join(root, 'Cephable.exe');
  try {
    const dirs = fs
      .readdirSync(root)
      .filter((d) => /^app-\d+\.\d+\.\d+$/.test(d))
      .sort((a, b) => {
        const pa = a.slice(4).split('.').map(Number);
        const pb = b.slice(4).split('.').map(Number);
        for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
        return 0;
      });
    for (let i = dirs.length - 1; i >= 0; i--) {
      const p = path.join(root, dirs[i], 'Cephable.exe');
      if (fs.existsSync(p)) return p;
    }
  } catch {
    /* fall through to the stub path */
  }
  return fallback;
}

export const APP_EXE = env('CEPHABLE_EXE', findAppExe());
export const APP_AVAILABLE = fs.existsSync(APP_EXE);

/**
 * This harness targets Cephable for Windows (Squirrel install layout + the
 * win-* llama.cpp builds). On other platforms the suites skip with this
 * explicit reason rather than failing or pretending to run.
 */
export const IS_WINDOWS = process.platform === 'win32';
export const PLATFORM_SKIP_REASON =
  'Windows-only harness: targets Cephable for Windows (Squirrel layout + win llama builds). ' +
  'Other platforms are not tested; see README.';

/**
 * Optional pacing for a recorded demo: set DEMO_DELAY_MS to insert a short
 * pause at key moments so a screen recording is easier to follow. Default 0 =
 * run as fast as possible.
 */
export const DEMO_DELAY_MS = Number(process.env.DEMO_DELAY_MS ?? '0');
export function demoPause(): Promise<void> {
  return DEMO_DELAY_MS > 0 ? new Promise((r) => setTimeout(r, DEMO_DELAY_MS)) : Promise.resolve();
}

/**
 * Redacts machine-specific paths in console output: the user's home dir and
 * temp dir become `~` / `%TEMP%` so shared logs and recordings don't leak the
 * owner's username. Real absolute paths are still sent to the app/agent — only
 * the *displayed* text is scrubbed.
 */
export function redactPath(p: string): string {
  const home = os.homedir().replace(/\\/g, '/');
  const tmp = os.tmpdir().replace(/\\/g, '/');
  return p.replace(/\\/g, '/').replace(new RegExp(tmp, 'g'), '%TEMP%').replace(new RegExp(home, 'g'), '~');
}

export const USER_DATA = env(
  'CEPHABLE_USER_DATA',
  path.join(os.homedir(), 'AppData', 'Roaming', 'Cephable'),
);
export const USER_DATA_AVAILABLE = fs.existsSync(USER_DATA);

export const AUTOMATE_PORT = Number(env('CEPHABLE_AUTOMATE_PORT', '4317'));

/** The on-device LLM runtime the app ships with (llama.cpp builds + models). */
export interface LlamaRuntime {
  flavor: 'win-cuda-x64' | 'win-cpu-x64';
  serverExe: string;
  modelFile: string;
  /** fall back to CPU when CUDA isn't present */
  accelerator: string;
}

const MODEL_SUBDIR = path.join('storage', 'cache', 'gemma-4-E4B-it-Q4_K_M', 'gemma-4-E4B-it-Q4_K_M.gguf');
const bundledLlama = path.join(path.dirname(APP_EXE), 'resources', 'llama');

/** Prefer the CUDA build the app downloaded, else the bundled CPU build. */
export function resolveLlamaRuntime(): LlamaRuntime {
  const cuda = {
    flavor: 'win-cuda-x64' as const,
    serverExe: path.join(USER_DATA, 'storage', 'llama', 'win-cuda-x64', 'llama-server.exe'),
    modelFile: path.join(USER_DATA, MODEL_SUBDIR),
    accelerator: 'cuda',
  };
  const cpu = {
    flavor: 'win-cpu-x64' as const,
    serverExe: path.join(bundledLlama, 'win-cpu-x64', 'llama-server.exe'),
    modelFile: path.join(USER_DATA, MODEL_SUBDIR),
    accelerator: 'cpu',
  };
  return fs.existsSync(cuda.serverExe) ? cuda : cpu;
}

export const LLAMA_AVAILABLE = (() => {
  const r = resolveLlamaRuntime();
  return fs.existsSync(r.serverExe) && fs.existsSync(r.modelFile);
})();

/** A free port for the standalone llama-server (stable within a run). */
export function llamaPort(): number {
  if (process.env.CEPHABLE_LLAMA_PORT) return Number(process.env.CEPHABLE_LLAMA_PORT);
  return 9300 + (process.pid % 200);
}
