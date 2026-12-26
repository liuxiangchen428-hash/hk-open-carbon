import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const cwd = fileURLToPath(new URL('../../power/', import.meta.url));
export const python = join(cwd, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const error = reason => ({ status: 'error', reason });

export function createBridge({ command = python, argv = ['-X', 'utf8', '-m', 'hkpower.server'],
  timeoutMs = 240000, onDiagnostic = line => process.stderr.write(line), dataset = 'full' } = {}) {
  let child, failure, closed = false, serial = 0, tail = Promise.resolve();
  const pending = new Map();

  function launch() {
    const proc = spawn(command, argv, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, HKPOWER_DATASET: dataset } });
    child = proc;
    proc.stderr.setEncoding('utf8').on('data', onDiagnostic);
    function stop(reason) {
      if (child !== proc) return;
      child = undefined;
      proc.kill();
      failure = { ...error(reason), fatal: true };
      for (const done of pending.values()) done(failure);
    }
    proc.on('error', e => stop(e.message));
    proc.stdin.on('error', e => stop(e.message));
    proc.on('close', code => stop('Power process exited: ' + code));
    createInterface({ input: proc.stdout }).on('line', line => {
      if (child !== proc) return;
      try {
        const { id, result } = JSON.parse(line);
        if (!pending.has(id) || !result?.status) throw new Error('Invalid power response');
        pending.get(id)(result);
      } catch {
        stop('Invalid JSON from power process');
      }
    });
  }

  // Serial requests give every solve its own timeout and preserve run IDs.
  function send(name, args) {
    if (failure) return failure;
    if (closed) return error('Power bridge is closed');
    const id = ++serial;
    const line = JSON.stringify({ id, name, args }) + '\n';
    if (!child) launch();
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const proc = child;
        child = undefined;
        proc.kill();
        pending.get(id)(error('Power request timed out. Process stopped and run cache cleared.'));
      }, timeoutMs);
      pending.set(id, result => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(result);
      });
      child.stdin.write(line);
    });
  }

  return {
    get failed() { return Boolean(failure) && !closed; },
    call(name, args = {}) {
      tail = tail.then(() => send(name, args)).catch(() => ({ ...error('Power process unavailable'), fatal: true }));
      return tail;
    },
    async close() {
      closed = true;
      if (!child) return;
      const proc = child;
      await new Promise(resolve => {
        const timer = setTimeout(() => proc.kill(), 1500);
        proc.once('close', () => { clearTimeout(timer); resolve(); });
        proc.stdin.end();
      });
    },
  };
}
