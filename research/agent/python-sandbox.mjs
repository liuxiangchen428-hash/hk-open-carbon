import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { binary, verified } from '../setup.mjs';

export const pythonTool = {
  name: 'run_python', description: 'Run a fresh, isolated MicroPython calculation. Print the result. No network, files or host APIs.',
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
      env: {}, execArgv: ['--max-old-space-size=64'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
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

// This pinned module defines one unbounded memory. Add a 32 MiB maximum
// before compilation. Fail closed on any change to the memory declaration.
function boundedModule(bytes) {
  let i = 8;
  while (i < bytes.length) {
    const id = bytes[i++];
    let size = 0, shift = 0;
    do {
      size |= (bytes[i] & 127) << shift;
      shift += 7;
    } while (bytes[i++] & 128);
    if (id === 5) {
      if (size !== 3 || !bytes.subarray(i, i + size).equals(Buffer.from([1, 0, 3]))) break;
      return new WebAssembly.Module(Buffer.concat([
        bytes.subarray(0, i - 1), Buffer.from([5, 1, 1, 3, 128, 4]), bytes.subarray(i + size),
      ]));
    }
    i += size;
  }
  throw new Error('Unexpected Python memory declaration');
}

function execute({ code, output_limit }) {
  const module = boundedModule(verified(readFileSync(binary)));
  const result = { ...blank };
  const args = ['micropython', '-c', code].map((s) => Buffer.from(s + '\0'));
  let memory, remaining = output_limit;
  const view = () => new DataView(memory.buffer);
  const set = (p, n) => view().setUint32(p, n, true);
  const get = (p) => view().getUint32(p, true);
  const output = { 1: [], 2: [] };
  const exit = Symbol('exit');
  // No node:wasi, preopened descriptors, host callbacks, JS bridge or environment.
  // Unsupported syscalls only return an errno. All pointers are guest offsets.
  const wasi = Object.create(null);
  for (const { name, module: ns } of WebAssembly.Module.imports(module)) {
    if (ns === 'wasi_snapshot_preview1') wasi[name] = () => 8; // EBADF
  }
  Object.assign(wasi, {
    args_sizes_get(n, bytes) {
      set(n, args.length); set(bytes, args.reduce((sum, a) => sum + a.length, 0)); return 0;
    },
    args_get(argv, p) {
      for (const a of args) {
        set(argv, p);
        new Uint8Array(memory.buffer, p, a.length).set(a);
        argv += 4; p += a.length;
      }
      return 0;
    },
    environ_sizes_get(n, size) { set(n, 0); set(size, 0); return 0; },
    environ_get() { return 0; },
    fd_write(fd, ptr, count, written) {
      if (fd !== 1 && fd !== 2) return 8;
      let total = 0;
      for (let i = 0; i < count; i++, ptr += 8) {
        const size = get(ptr + 4), take = Math.min(size, remaining);
        if (take) output[fd].push(Buffer.from(new Uint8Array(memory.buffer, get(ptr), take)));
        remaining -= take;
        total += size;
        if (take < size) result.truncated = true;
      }
      set(written, total);
      return 0;
    },
    proc_exit(status) {
      if (status) result.error = 'Python exited with status ' + status;
      throw exit;
    },
  });
  const deny = () => { throw new Error('Host calls are disabled'); };
  const instance = new WebAssembly.Instance(module, {
    wasi_snapshot_preview1: wasi, micropython_wasm: { host_call: deny, host_result_cap: deny },
  });
  memory = instance.exports.memory;
  try { instance.exports._start(); }
  catch (e) { if (e !== exit) result.error = 'Python trapped or attempted a disabled operation'; }
  result.stdout = Buffer.concat(output[1]).toString();
  result.stderr = Buffer.concat(output[2]).toString();
  return result;
}

if (process.argv[2] === '--guest' && process.send) {
  process.once('message', (request) => process.send(execute(request), () => process.disconnect()));
}
