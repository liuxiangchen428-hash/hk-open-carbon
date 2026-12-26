import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { image, runPython, dockerEnvironment } from '../research/power/docker.mjs';
import { environment, openJob } from '../research/power/suite.mjs';
import { root } from '../research/common.mjs';

function skip() {
  if (process.env.HKPOWER_REQUIRE_DOCKER === '1') return false;
  if (process.platform === 'win32' && process.env.GITHUB_ACTIONS) return 'Windows CI cannot run Linux containers';
  try { image(); return false; } catch (e) { return e.message; }
}
const options = { skip: skip() };
const running = () => execFileSync('docker', ['ps', '-aq', '--filter', 'name=hkpower-c2-'], { encoding: 'utf8' }).trim();

test('fresh isolated non-root C2 with bounded resources, output and lifetime', options, async () => {
  const env = await dockerEnvironment();
  assert.match(env.pip_freeze, /pypsa==/);
  assert.doesNotMatch(env.pip_freeze, /pytest==/);
  const before = running();
  process.env.HKPOWER_FAKE_KEY = 'fixture-only';
  try {
    const result = await runPython(`
import os, socket, importlib.util
from pathlib import Path
assert os.getuid() != 0 and 'HKPOWER_FAKE_KEY' not in os.environ
assert not Path(${JSON.stringify(root)}).exists()
assert importlib.util.find_spec("hkpower") is None
assert sorted(os.listdir('/data')) == ['load_profiles.csv','power_data.csv']
assert len(Path('/data/power_data.csv').read_text().splitlines()) == 742
try: Path('/data/probe').write_text('x')
except OSError: pass
else: raise AssertionError('writable')
assert {name for _,name in socket.if_nameindex()} == {'lo'}
assert socket.socket().connect_ex(('192.0.2.1', 80)) != 0
Path('/tmp/probe').touch()
print('isolated')`);
    assert.equal(result.error, null, result.stderr);
    assert.equal(result.stdout.trim(), 'isolated');
  } finally { delete process.env.HKPOWER_FAKE_KEY; }
  const loop = await runPython('while True: pass', { timeout_ms: 2000 });
  assert.equal(loop.timed_out, true);
  assert.equal(running(), before);
  const oom = await runPython('x = bytearray(3 * 1024**3)');
  assert.ok(oom.error && !oom.timed_out);
  const out = await runPython('import os; assert not os.path.exists("/tmp/probe"); print("a"*1000000)');
  assert.equal(out.truncated, true);
  assert.equal(out.stdout.length, 8192);
  assert.equal(out.error, null);
  assert.ok((await runPython('x'.repeat(65537))).error);
  assert.equal(running(), before);
});

test('C2-free alone checks the shared image and reads both updated CSVs', options, async () => {
  const env = await environment(['C2-free']);
  assert.equal(env.C2.id, image().id);
  const job = await openJob('C2-free', {}, [], env);
  try {
    const result = await job.call('run_python', { code: `
import csv
with open('/data/power_data.csv') as f:
    assert len(list(csv.DictReader(f))) == 741
with open('/data/load_profiles.csv') as f:
    print(len([float(row['CLP_2024']) for row in csv.DictReader(f)]))` });
    assert.equal(result.error, null, result.stderr);
    assert.equal(result.stdout.trim(), '8760');
  } finally { await job.close(); }
});

test('G jobs in both Python groups see only the holdout table in a mixed batch', options, async () => {
  const question = { type: 'G' };
  const groups = ['C2', 'C2-free'];
  const env = await environment(groups, [question, { type: 'B' }]);
  assert.notEqual(env['C2-holdout'].id, env.C2.id);
  for (const group of groups) {
    const job = await openJob(group, {}, [], env, question);
    try {
      const result = await job.call('run_python', { code: `
import csv, os
assert sorted(os.listdir('/data')) == ['load_profiles.csv', 'power_data.csv']
with open('/data/power_data.csv') as f:
    rows = list(csv.DictReader(f))
assert len(rows) == 626
for row in rows:
    if row['year'] in ('2024', '2025'):
        assert not row['item'].startswith(('ghg', 'sent_out', 'fuel_coal', 'fuel_gas', 'cost'))
print('holdout')` });
      assert.equal(result.error, null, result.stderr);
      assert.equal(result.stdout.trim(), 'holdout');
    } finally { await job.close(); }
  }
});

const setup = `
import pypsa, pandas as pd, logging
logging.disable(logging.CRITICAL)
def grid(load):
    n = pypsa.Network()
    n.set_snapshots(range(len(load)))
    n.add('Carrier', 'AC')
    n.add('Bus', 'grid', carrier='AC')
    n.add('Load', 'demand', bus='grid', p_set=load)
    return n
def solve(n, **kwargs):
    assert n.optimize(solver_name='highs', io_api='direct', include_objective_constant=False,
        solver_options={'threads':1,'output_flag':False}, **kwargs) == ('ok','optimal')
    return n.generators_t.p.sum()
`;
test('C2 solves the supplied three-hour cases and a full year within 120 seconds per call', options, async () => {
  const cases = {
    small: `
for limit, expected in [(300,(300,300,0,420)), (150,(400,150,50,310))]:
    n = grid([100,200,300])
    for name, cap, cost in [('gas',150,500),('coal',200,300),('missing',300,100000)]:
        n.add('Generator',name,bus='grid',carrier='AC',p_nom=cap,marginal_cost=cost)
    def bound(n,snapshots):
        n.model.add_constraints(n.model.variables['Generator-p'].sel(name='coal').sum() <= limit)
    p = solve(n,extra_functionality=bound)
    assert (p.gas,p.coal,p.missing,p.gas*.4+p.coal) == expected
`,
    year: `
load = pd.read_csv('/data/load_profiles.csv')['CLP_2025']
assert len(load) == 8760
n = grid(load)
n.add('Generator','gas',bus='grid',carrier='AC',p_nom=load.max()+1,marginal_cost=1)
assert abs(solve(n).gas-load.sum()) < .001
`,
  };
  for (const [name, code] of Object.entries(cases)) {
    const start = performance.now();
    const r = await runPython(setup + code + "\nprint('solved')");
    const elapsed = performance.now() - start;
    console.log('C2_MS', name, elapsed);
    assert.equal(r.error, null, r.stderr);
    assert.match(r.stdout, /solved/);
    assert.ok(elapsed < 120000);
  }
});
