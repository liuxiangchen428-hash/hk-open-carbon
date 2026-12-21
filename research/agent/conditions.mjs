import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { schemas } from '../../agent/tools/schemas.mjs';
import { pythonTool } from './python-sandbox.mjs';
import { corpus, tariffText } from './corpus.mjs';

export const conditions = ['C0', 'C1', 'C2', 'C3', 'C3-no-bill', 'C3-no-supply'];
const prompts = Object.fromEntries(['base', ...conditions].map((key) =>
  [key, readFileSync(new URL('../prompts/' + key + '.md', import.meta.url), 'utf8')]));
export const promptHashes = Object.fromEntries(Object.entries(prompts).map(([key, text]) =>
  [key + '.md', createHash('sha256').update(text).digest('hex')]));

export function prepare(condition, question, data) {
  if (!conditions.includes(condition)) throw new Error('Unknown condition');
  let tools = [], reference = '';
  if (condition === 'C1' || condition === 'C2') reference = corpus(question, data);
  if (condition === 'C2') tools = [pythonTool];
  if (condition.startsWith('C3')) {
    const omit = { 'C3-no-bill': 'estimate_usage_from_bill', 'C3-no-supply': 'resolve_supply_area' };
    tools = schemas.filter((s) => s.name !== omit[condition]);
    if (condition === 'C3-no-bill') reference = tariffText(data);
  }
  const system = [prompts.base.trim(), prompts[condition].trim(), reference].filter(Boolean).join('\n\n');
  return { tools, reference, messages: [
    { role: 'system', content: system }, { role: 'user', content: question.question },
  ] };
}
