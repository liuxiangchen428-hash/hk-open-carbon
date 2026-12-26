import { InfrastructureError } from '../agent/infrastructure.mjs';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createBridge, python } from '../../agent/power-tools/bridge.mjs';
import { schemas } from '../../agent/power-tools/schemas.mjs';
import { sha } from '../common.mjs';
import { corpus, datasetOf } from './corpus.mjs';
import { dockerEnvironment, runPython } from './docker.mjs';
export { parseAnswer, parseQuestions } from './answer.mjs';
export { scoreOne, metrics } from './score.mjs';

export const conditions = ['C0', 'C1', 'C2', 'C3', 'C3-no-check', 'C3-no-minimum', 'C2-free'];
const prompts = Object.fromEntries(['base', 'final', 'scenarios', 'scenarios-free', 'holdout', ...conditions].map(k =>
  [k, readFileSync(new URL('../prompts/power/' + k + '.md', import.meta.url), 'utf8')]));
export const finalPrompt = prompts.final.trim();
const material = { full: corpus(), holdout: corpus({ dataset: 'holdout' }) };
const freeMaterial = {
  full: corpus({ includeConventions: false }),
  holdout: corpus({ dataset: 'holdout', includeConventions: false }),
};
const usesPython = condition => condition === 'C2' || condition === 'C2-free';
export const promptHashes = Object.fromEntries(Object.entries(prompts).map(([k, s]) => [k + '.md', sha(s)]));
promptHashes.corpus = sha(material.full);
promptHashes['corpus-free'] = sha(freeMaterial.full);
promptHashes['corpus-holdout'] = sha(material.holdout);
promptHashes['corpus-free-holdout'] = sha(freeMaterial.holdout);
const pythonTool = {
  name: 'run_python',
  description: 'Run Python with PyPSA and HiGHS. Each call is fresh, with no saved variables or files. Read CSVs in /data. No network. Disable solver logs as they count toward the output limit.',
  parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'], additionalProperties: false },
};

export function prepare(condition, question, maxRounds = 10) {
  if (!conditions.includes(condition)) throw new Error('Unknown power condition');
  const dataset = datasetOf(question);
  const free = condition === 'C2-free';
  const reference = free ? freeMaterial[dataset] : ['C1', 'C2'].includes(condition) ? material[dataset] : '';
  const scenarios = free ? prompts['scenarios-free'] : prompts.scenarios;
  const base = prompts.base.trim().replace('{scenarios}', scenarios.trim());
  const omit = { 'C3-no-check': 'check_run', 'C3-no-minimum': 'find_minimum' };
  const tools = condition.startsWith('C3') ? schemas.filter(s => s.name !== omit[condition])
    : usesPython(condition) ? [pythonTool] : [];
  const instructions = prompts[condition].trim().replaceAll('{max_rounds}', String(maxRounds));
  const notice = dataset === 'holdout' ? prompts.holdout.trim() : '';
  const system = [base, notice, instructions, reference].filter(Boolean).join('\n\n');
  return { tools, reference, messages: [
    { role: 'system', content: system }, { role: 'user', content: question.question },
  ] };
}

export async function environment(groups, questions = []) {
  const env = {};
  if (groups.some(g => g.startsWith('C3'))) {
    const run = (...args) => {
      try { return execFileSync(python, args, { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim(); }
      catch { throw new InfrastructureError('C3 Python unavailable. Check power/.venv and pip.'); }
    };
    env.C3 = { python: run('--version'), pip_freeze: run('-m', 'pip', 'freeze') };
    if (!env.C3.pip_freeze.includes('pypsa==')) throw new InfrastructureError('Install power/requirements.txt in power/.venv.');
  }
  if (groups.some(usesPython)) {
    env.C2 = await dockerEnvironment();
    if (questions.some(q => datasetOf(q) === 'holdout')) env['C2-holdout'] = await dockerEnvironment('holdout');
  }
  return env;
}

const hidden = new Set(['data_sha256', 'source_ids', 'pending_ids', 'baseline_pending_ids', 'display',
  'elapsed_s', 'balance_error', 'solve_count', 'evaluated_count']);
export function compact(name, result) {
  if (result.status === 'error' || name === 'run_python') return result;
  const lookup = name === 'get_power_data';
  return JSON.parse(JSON.stringify(result, (key, x) => {
    if (hidden.has(key) || (lookup && key === 'display_value')) return undefined;
    if (key === 'assumption_details') return x.map(({ code, en }) => ({ code, en }));
    if (typeof x === 'number' && !(lookup && key === 'value')) return Number(x.toPrecision(6));
    return x;
  }));
}

function ids(r) {
  return [r.status, r.run_id, r.result?.run_id, r.previous?.run_id, r.closest?.run_id];
}

export async function openJob(condition, config, history, env, question = {}) {
  const dataset = datasetOf(question);
  if (!condition.startsWith('C3')) {
    const image = dataset === 'holdout' ? env?.['C2-holdout'] : env?.C2;
    return { call: (_, args) => runPython(args?.code, config.sandbox, image?.id, dataset), close() {} };
  }
  const bridge = createBridge({ dataset, timeoutMs: config.tool_timeout_ms ?? 240000, onDiagnostic() {} });
  try {
    for (const { name, args, result } of history) {
      // An unmet minimum can still cache a closest run.
      if (!['run_dispatch', 'find_minimum'].includes(name) || (result.status !== 'ok' && !result.closest)) continue;
      const replay = await bridge.call(name, args);
      if (replay.fatal) throw new InfrastructureError('Power process failed during replay. Check power/.venv.');
      if (JSON.stringify(ids(result)) !== JSON.stringify(ids(replay))) throw new Error('Power replay run_id mismatch');
    }
    return bridge;
  } catch (error) {
    await bridge.close();
    throw error;
  }
}
