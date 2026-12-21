import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run_python } from '../research/agent/python-sandbox.mjs';

test('isolated Python supports arithmetic and bounds output', async () => {
  const r = await run_python('print(1+1)');
  assert.deepEqual(r, { stdout: '2\n', stderr: '', error: null, timed_out: false, truncated: false });
  const long = await run_python("print('x'*1000)", { output_limit: 20 });
  assert.equal(long.stdout.length, 20);
  assert.ok(long.truncated);
});

test('guest cannot read or write host files, use network, or bridge to JS', async () => {
  for (const code of ["open('README.md').read()", "open('guest-write', 'w')",
    "import socket; socket.socket()", 'import js', 'import pyodide.http', 'import os; print(os.environ)']) {
    const r = await run_python(code);
    assert.ok(r.error && r.stderr && !r.timed_out, code);
  }
});

test('a runaway calculation is killed and the next process is fresh', async () => {
  const r = await run_python('while True: pass', { timeout_ms: 500 });
  assert.equal(r.timed_out, true);
  assert.equal((await run_python('print(1+1)')).stdout, '2\n');
});
