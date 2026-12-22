import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createBridge, python } from '../agent/power-tools/bridge.mjs';
import { schemas } from '../agent/power-tools/schemas.mjs';

test('five power schemas provide a CSV-derived English glossary', () => {
  assert.equal(schemas.length, 5);
  for (const code of schemas[0].parameters.properties.item.enum) {
    assert.ok(schemas[0].description.includes(code + ' = '));
  }
});

const mock = code => createBridge({ command: process.execPath, argv: ['-e', code], timeoutMs: 1000 });
test('bridge correlates responses, returns errors and closes', async t => {
  const bridge = mock(`
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,name} = JSON.parse(line);
      const result = name === 'bad' ? {status:'error',reason:'invalid input'} : {status:'ok',id};
      console.log(JSON.stringify({id,result}));
    });`);
  t.after(() => bridge.close());
  const [first, second] = await Promise.all([bridge.call('get_power_data'), bridge.call('bad')]);
  assert.equal(first.status, 'ok');
  assert.equal(second.reason, 'invalid input');
  await bridge.close();
  assert.equal((await bridge.call('bad')).status, 'error');
});

test('timeout, invalid JSON and child exit are structured errors', async () => {
  for (const [code, reason] of [['setInterval(()=>{},100)', /timed out/],
    ['console.log("bad")', /JSON|Unexpected/], ['process.exit(2)', /exited|pipe/i]]) {
    const bridge = mock(code);
    const row = await bridge.call('check_run');
    assert.equal(row.status, 'error');
    assert.match(row.reason, reason);
    assert.equal(!!row.fatal, !row.reason.includes('timed out'));
    await bridge.close();
  }
});

const installed = spawnSync(python, ['-c', 'import pypsa,highspy'], { windowsHide: true }).status === 0;
test('Python keeps one session for dispatch, diagnostics and exceptions', {
  skip: !installed && !process.env.HKPOWER_REQUIRE_SOLVER && 'Install power/.venv with PyPSA and HiGHS for real dispatch',
}, async t => {
  const bridge = createBridge({ onDiagnostic() {} });
  t.after(() => bridge.close());
  const args = { company: 'HKE', base_year: 2025 };
  const source = await bridge.call('get_power_data', { company: args.company, year: args.base_year, item: 'electricity_sold' });
  assert.ok(source.row_id && source.url && source.value > 0, source.reason);
  const bad = await bridge.call('run_dispatch', { ...args, gas_add_mw: -1 });
  assert.equal(bad.status, 'error');
  assert.match(bad.reason, /gas_add_mw/);
  const row = await bridge.call('run_dispatch', args);
  assert.equal(row.status, 'ok', row.reason);
  assert.equal(row.coal_floor_gwh, null);
  assert.ok(row.fuel_cost_hkd > 0);
  assert.ok(!('cost_hkd' in row));
  const checked = await bridge.call('check_run', { run_id: row.run_id });
  assert.equal(checked.balanced, true, checked.reason);
  assert.equal(checked.used_pending, false);
  assert.ok(checked.assumptions.includes('pollutant_planning'));
  const lamma = checked.pollutants.LAMMA;
  assert.deepEqual(['so2', 'nox', 'rsp'].map(k => lamma[k].base_year_published_t), [1010, 2850, 80]);
  for (const item of Object.values(lamma)) {
    assert.ok(!('exceeds' in item));
    assert.equal(item.pct_of_cap, item.estimate_t / item.cap_t * 100);
  }
  assert.ok(row.is_estimate && row.emissions_kt > 0);
  const minimum = await bridge.call('find_minimum', { ...args, vary: 'gas_add_mw', target: 'no_shortage' });
  assert.equal(minimum.minimum_mw, 0, minimum.reason);
  assert.equal(minimum.solve_count, 0);
  const comparison = await bridge.call('compare_runs', { run_id_0: row.run_id, run_id_1: minimum.result.run_id });
  assert.equal(comparison.delta_kt, 0, comparison.reason);
});
