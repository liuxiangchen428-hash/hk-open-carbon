import { InfrastructureError } from '../agent/infrastructure.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isMain, root, sha } from '../common.mjs';

const cache = join(root, '.cache');
const read = path => readFileSync(join(root, path));
function inputs(dataset = 'full') {
  if (!['full', 'holdout'].includes(dataset)) throw new Error('Unknown power dataset');
  return {
    Dockerfile: read('research/power/docker/Dockerfile'),
    'requirements.txt': read('power/requirements.txt').toString().replace(/^pytest[^\n]*\n?/gm, ''),
    'power_data.csv': read(dataset === 'holdout' ? 'power/data/power_data_holdout.csv' : 'power/data/power_data.csv'),
    'load_profiles.csv': read('power/data/load_profiles.csv'),
  };
}
const tag = files => 'hkpower-c2:' + sha(Buffer.concat(Object.values(files).map(x => Buffer.from(x)))).slice(0, 12);
const docker = (...args) => execFileSync('docker', args, {
  windowsHide: true, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

function checkDaemon() {
  try { docker('info', '--format', '{{.ServerVersion}}'); }
  catch { throw new InfrastructureError('Docker unavailable. Install or start Docker with Linux containers.'); }
}

function build(dataset) {
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(join(cache, 'power-build-'));
  try {
    const files = inputs(dataset);
    for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), value);
    execFileSync('docker', ['build', '-t', tag(files), dir], { stdio: 'inherit' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function image(dataset = 'full') {
  const name = tag(inputs(dataset));
  try {
    const id = docker('image', 'inspect', '--format', '{{.Id}}', name);
    if (/^sha256:[a-f0-9]{64}$/.test(id)) return { tag: name, id };
  } catch { checkDaemon(); }
  throw new InfrastructureError('Missing C2 image. Run node research/power/docker.mjs build (' + name + ').');
}

function cleanup(name) {
  try { docker('kill', name); } catch { /* May already have exited. */ }
  try { docker('rm', '-f', name); } catch { /* --rm can win the race. */ }
  if (docker('ps', '-aq', '--filter', 'name=^/' + name + '$')) throw new InfrastructureError('Container still present: ' + name + '. Check Docker cleanup.');
}

const active = new Set();
function onExit() {
  for (const name of active) {
    try { cleanup(name); } catch { console.error('Check Docker cleanup for ' + name); }
  }
}
function terminate() { process.exit(143); }
function track(name) {
  if (!active.size) {
    process.once('exit', onExit);
    process.once('SIGTERM', terminate);
    if (!process.listenerCount('SIGINT')) process.once('SIGINT', terminate);
  }
  active.add(name);
}
function forget(name) {
  active.delete(name);
  if (!active.size) {
    process.off('exit', onExit);
    process.off('SIGTERM', terminate);
    process.off('SIGINT', terminate);
  }
}

export function checkExit(status, timedOut, probe = checkDaemon) {
  if (status === 125) throw new InfrastructureError('Docker run failed (125). Check the Docker engine and resources.');
  if (timedOut || status === 0 || status === 137) return;
  probe();
  if (status == null) throw new InfrastructureError('Docker process failed. Check the Docker CLI.');
}

export async function runPython(code, options, expectedId, dataset = 'full') {
  try { return await execute(code, options, expectedId, dataset); }
  catch (e) {
    if (e instanceof InfrastructureError) throw e;
    checkDaemon();
    throw new InfrastructureError('C2 container setup or cleanup failed. Check the local Docker engine.');
  }
}

async function execute(code, { timeout_ms = 120000, output_limit = 8192 } = {}, expectedId, dataset) {
  const result = { stdout: '', stderr: '', error: null, timed_out: false, truncated: false };
  if (typeof code !== 'string' || code.includes('\0') || Buffer.byteLength(code) > 65536) {
    return { ...result, error: 'Expected Python source of at most 64 KiB without NUL.' };
  }
  if (![timeout_ms, output_limit].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647)) {
    throw new Error('Invalid sandbox limits');
  }
  const { id } = image(dataset);
  if (expectedId && id !== expectedId) throw new InfrastructureError('C2 image changed. Restore the original image or start a new directory.');
  const name = 'hkpower-c2-' + randomUUID();
  // An empty CLI config prevents implicit proxy variables from the host Docker config.
  mkdirSync(cache, { recursive: true });
  const host = process.env.DOCKER_HOST || docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
  if (!/^(unix|npipe):/.test(host)) throw new Error('Use a local Docker engine');
  const config = mkdtempSync(join(cache, 'docker-config-'));
  const args = ['--config', config, '--host', host, 'run', '--pull=never', '--rm', '-i', '--name', name,
    '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m,mode=1777',
    '--memory', '2g', '--memory-swap', '2g', '--cpus', '2', '--pids-limit', '128',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '65534:65534',
    '--log-driver', 'none', '-e', 'HOME=/tmp', '-e', 'MPLCONFIGDIR=/tmp',
    '-e', 'OPENBLAS_NUM_THREADS=1', '-e', 'OMP_NUM_THREADS=1', '-e', 'POLARS_MAX_THREADS=2', id];
  track(name);
  try {
    const child = spawn('docker', args, { windowsHide: true, stdio: 'pipe' });
    const chunks = { stdout: [], stderr: [] };
    let left = output_limit;
    for (const key of Object.keys(chunks)) child[key].on('data', bytes => {
      const n = Math.min(bytes.length, left);
      if (n) chunks[key].push(Buffer.from(bytes.subarray(0, n)));
      left -= n;
      if (n < bytes.length) result.truncated = true;
    });
    child.stdin.on('error', () => {}); // An early exit may close the pipe.
    child.on('error', () => { result.error = 'Docker process failed'; });
    const done = new Promise(resolve => child.once('close', resolve));
    const timer = setTimeout(() => {
      result.timed_out = true;
      result.error = 'Python timed out';
      child.kill('SIGKILL');
    }, timeout_ms);
    child.stdin.end(code + '\n');
    const status = await done;
    clearTimeout(timer);
    checkExit(status, result.timed_out);
    if (status !== 0) result.error ??= 'Python exited with status ' + status;
    for (const key of Object.keys(chunks)) result[key] = Buffer.concat(chunks[key]).toString();
    return result;
  } finally {
    try { cleanup(name); forget(name); }
    finally { rmSync(config, { recursive: true, force: true }); }
  }
}

export async function dockerEnvironment(dataset = 'full') {
  const info = image(dataset);
  const r = await runPython('import subprocess,sys; subprocess.run([sys.executable,"-m","pip","freeze"],check=True)',
    { output_limit: 1024 * 1024 }, info.id, dataset);
  if (r.error || r.truncated || !r.stdout.includes('pypsa==')) throw new InfrastructureError('C2 pip freeze failed. Check the Docker image.');
  return { ...info, pip_freeze: r.stdout.trim() };
}

if (isMain(import.meta.url)) {
  const command = process.argv[2];
  if (!['build', 'check'].includes(command)) throw new Error('Use build or check');
  for (const dataset of ['full', 'holdout']) {
    if (command === 'build') build(dataset);
    console.log(dataset, await dockerEnvironment(dataset));
  }
}
