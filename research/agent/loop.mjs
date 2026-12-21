import { runTool } from '../../agent/tools/tools.mjs';
import { run_python } from './python-sandbox.mjs';
import { prepare } from './conditions.mjs';
import { parseAnswer } from './answer.mjs';
import { utc } from './adapters/http.mjs';

export function cost(usage, price) {
  if (!usage || price?.input == null || price?.output == null) return null;
  return (usage.input_tokens * price.input + usage.output_tokens * price.output) / 1e6;
}

export async function runLoop({ question, condition, data, adapter, config = {},
  checkpoint = () => {}, resume, shouldStop = () => false }) {
  const start = performance.now();
  const { tools, messages } = prepare(condition, question, data);
  const params = { max_tokens: config.max_tokens ?? 2048,
    temperature: config.supports_temperature === false ? null : config.temperature ?? 0 };
  const state = resume ?? {
    started_at: utc(), messages, tools, rounds: [], tool_calls: [], params,
    input_tokens: 0, output_tokens: 0, retries: 0, elapsed_ms: 0,
  };
  const previousTime = state.elapsed_ms;
  const update = () => {
    state.elapsed_ms = previousTime + performance.now() - start;
    state.cost_usd = cost(state.input_tokens === null ? null : state, config.usd_per_million);
  };
  const finish = (stopped, final_text = '', error = null) => {
    update();
    return { ...state, ended_at: utc(), stopped, final_text, ...parseAnswer(final_text), error };
  };

  while (state.rounds.length < (config.max_rounds ?? 10)) {
    if (shouldStop(state)) return finish('cost_limit');
    const at = utc();
    const began = performance.now();
    let reply;
    try {
      reply = await adapter.complete({ messages: state.messages, tools, params });
    } catch (e) {
      const retries = e.retries ?? [];
      state.retries += retries.length;
      const error = e.safe ? e.message : 'Model request failed';
      state.rounds.push({ at, retries, error, elapsed_ms: performance.now() - began });
      if (state.rounds.length === 1) state.input_tokens = state.output_tokens = null;
      return finish('error', '', error);
    }
    const { message, tool_calls, usage, model_returned, raw_id, retries = [] } = reply;
    state.rounds.push({ at, response_attempt_at: reply.at ?? at, model_returned, raw_id, usage,
      retries, elapsed_ms: performance.now() - began });
    state.retries += retries.length;
    for (const k of ['input_tokens', 'output_tokens']) {
      state[k] = usage && state[k] !== null ? state[k] + usage[k] : null;
    }
    state.messages.push(message);
    if (!tool_calls.length) return finish('final', message.content);

    for (const { id, name, args } of tool_calls) {
      const t = performance.now();
      let result;
      try {
        if (!tools.some((tool) => tool.name === name)) {
          result = { status: 'error', reason: 'Tool unavailable in this condition.' };
        } else if (name === 'run_python') {
          result = await run_python(args?.code, config.python);
        } else {
          result = runTool(name, args, data);
        }
      } catch {
        result = { status: 'error', reason: 'Tool execution failed.' };
      }
      state.tool_calls.push({ id, name, args, result, elapsed_ms: performance.now() - t });
      state.messages.push({ role: 'tool', tool_call_id: id, content: JSON.stringify(result) });
    }
    update();
    await checkpoint(state);
  }
  return finish('max_rounds');
}
