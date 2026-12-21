import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { binary, verified } from '../setup.mjs';

export const pythonTool = {
  name: 'run_python', description: 'Run a fresh, isolated CPython (WASI) calculation. Print the result. No network, host files, external packages or JavaScript.',
  parameters: { type: 'object', properties: { code: { type: 'string' } },
    required: ['code'], additionalProperties: false },
};

const blank = { stdout: '', stderr: '', error: null, timed_out: false, truncated: false };

export async function run_python(code, { timeout_ms = 10000, output_limit = 8192 } = {}) {
  if (typeof code !== 'string' || code.includes('\0') || Buffer.byteLength(code) > 65536) {
    return { ...blank, error: 'Expected Python source of at most 64 KiB without NUL.' };
  }
  if (![timeout_ms, output_limit].every((v) => Number.isSafeInteger(v) && v > 0 && v <= 2147483647)) {
    throw new Error('Invalid sandbox limits');
  }
  // A process boundary also contains runtime failures during WASM termination.
  return new Promise((resolve) => {
    const child = fork(new URL(import.meta.url), ['--guest'], {
      env: {}, execArgv: ['--max-old-space-size=128', '--wasm-max-mem-pages=2048'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let result;
    const timer = setTimeout(() => {
      result = { ...blank, timed_out: true, error: 'Python timed out' };
      child.kill('SIGKILL');
    }, timeout_ms);
    child.once('message', (message) => { result ??= message; });
    child.once('error', () => { result ??= { ...blank, error: 'Python process failed' }; });
    child.once('close', () => {
      clearTimeout(timer);
      resolve(result ?? { ...blank, error: 'Python exited without output. Check the installed runtime.' });
    });
    child.send({ code, output_limit });
  });
}

// Only this child loads the interpreter. No host directories, network sockets,
// inherited credentials, JavaScript bridge or dynamic package installation.
async function execute({ code, output_limit }) {
  const { unzipSync } = await import('fflate');
  const { WASI, Directory, PreopenDirectory, File, OpenFile, ConsoleStdout } =
    await import('@bjorn3/browser_wasi_shim');
  const files = unzipSync(verified(readFileSync(binary)));
  const root = new Map();
  for (const [name, bytes] of Object.entries(files)) {
    if (!name.startsWith('lib/') || name.endsWith('/')) continue;
    const parts = name.split('/');
    const leaf = parts.pop();
    let dir = root;
    for (const part of parts) {
      if (!dir.has(part)) dir.set(part, new Directory(new Map()));
      dir = dir.get(part).contents;
    }
    dir.set(leaf, new File(bytes, { readonly: true }));
  }
  const result = { ...blank };
  let remaining = output_limit;
  const output = { stdout: [], stderr: [] };
  const stream = (key) => new ConsoleStdout((bytes) => {
    const take = Math.min(remaining, bytes.length);
    if (take) output[key].push(Buffer.from(bytes.subarray(0, take)));
    if (take < bytes.length) result.truncated = true;
    remaining -= take;
  });
  const wasi = new WASI(['python', '-B', '-S', '-X', 'utf8', '-'],
    ['PYTHONHOME=/', 'PYTHONHASHSEED=0', 'PYTHON_COLORS=0'], [
      new OpenFile(new File(Buffer.from(code + '\n'), { readonly: true })),
      stream('stdout'), stream('stderr'), new PreopenDirectory('/', root),
    ]);
  const imports = wasi.wasiImport;
  for (const name of Object.keys(imports)) {
    if (name.startsWith('sock_') || /^path_(create|remove|rename|unlink|symlink|link)/.test(name)) {
      imports[name] = () => 76; // WASI ENOTCAPABLE
    }
  }
  const open = imports.path_open;
  imports.path_open = (...args) => (args[4] & 9) ? 76 : open(...args); // No CREAT or TRUNC.
  const module = new WebAssembly.Module(files['python.wasm']);
  const guest = new WebAssembly.Instance(module, { wasi_snapshot_preview1: imports });
  try {
    const status = wasi.start(guest);
    if (status) result.error = 'Python exited with status ' + status;
  } catch {
    result.error = 'Python trapped or attempted a disabled operation';
  }
  result.stdout = Buffer.concat(output.stdout).toString();
  result.stderr = Buffer.concat(output.stderr).toString();
  return result;
}

if (process.argv[2] === '--guest' && process.send) {
  process.once('message', async (request) => {
    try {
      process.send(await execute(request), () => process.disconnect());
    } catch (e) {
      process.send({ ...blank, error: 'CPython initialisation failed: ' + e.message }, () => process.disconnect());
    }
  });
}
