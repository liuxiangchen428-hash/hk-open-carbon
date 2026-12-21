import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run_python } from '../research/agent/python-sandbox.mjs';

test('isolated Python supports arithmetic and bounds output', async () => {
  const r = await run_python('print(1+1)');
  assert.deepEqual(r, { stdout: '2\n', stderr: '', error: null, timed_out: false, truncated: false });
  const modules = await run_python(`import sys, math, json, statistics, fractions, decimal, os
assert sys.implementation.name == 'cpython'
assert not os.environ.get('PATH')
print(decimal.Decimal('0.1') + decimal.Decimal('0.2'))
print(statistics.mean([1, 2, 3]), fractions.Fraction(1, 2))
print(json.dumps(math.sqrt(4)))`);
  assert.equal(modules.stdout, '0.3\n2 1/2\n2.0\n', JSON.stringify(modules));
  const long = await run_python("print('x'*1000)", { output_limit: 20 });
  assert.equal(long.stdout.length, 20);
  assert.ok(long.truncated);
});

test('guest cannot read or write host files, use network, or bridge to JS', async () => {
  for (const code of ["open('README.md').read()", "open('guest-write', 'w')",
    "import socket; socket.socket()", 'import js', 'import pyodide.http']) {
    const r = await run_python(code);
    assert.ok(r.error && r.stderr && !r.timed_out, code + JSON.stringify(r));
  }
});

test('a runaway calculation is killed and the next process is fresh', async () => {
  const r = await run_python('while True: pass', { timeout_ms: 500 });
  assert.equal(r.timed_out, true);
  assert.equal((await run_python('print(1+1)')).stdout, '2\n');
});
