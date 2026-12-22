import { transport, usage } from './http.mjs';

function message(m) {
  if (m.role === 'tool') return { role: m.role, tool_call_id: m.tool_call_id, content: m.content };
  if (!m.tool_calls?.length) return m;
  return { ...m, tool_calls: m.tool_calls.map(({ id, name, raw_arguments, args }) => ({
    id, type: 'function', function: { name, arguments: raw_arguments ?? JSON.stringify(args) },
  })) };
}

const protocol = {
  headers: (key) => ({ authorization: 'Bearer ' + key }),
  request(config, messages, tools, { temperature, max_tokens }) {
    return {
      model: config.model, messages: messages.map(message),
      [config.token_field ?? 'max_tokens']: max_tokens,
      ...(temperature != null && { temperature }),
      ...(tools.length && { tools: tools.map((fn) => ({ type: 'function', function: fn })) }),
    };
  },
  response(raw) {
    const m = raw.choices[0].message;
    const tool_calls = (m.tool_calls ?? []).map(({ id, function: fn }) => {
      let args;
      try { args = JSON.parse(fn.arguments); } catch { args = null; }
      return { id, name: fn.name, args, raw_arguments: fn.arguments };
    });
    return {
      message: { role: 'assistant', content: m.content ?? '', tool_calls,
        ...(m.reasoning_content != null && { reasoning_content: m.reasoning_content }) },
      tool_calls, usage: usage(raw.usage?.prompt_tokens, raw.usage?.completion_tokens,
        raw.usage?.completion_tokens_details?.reasoning_tokens ?? raw.usage?.reasoning_tokens,
        raw.usage?.prompt_tokens_details?.cached_tokens ?? raw.usage?.prompt_cache_hit_tokens),
      finish_reason: raw.choices[0].finish_reason ?? null,
      model_returned: raw.model ?? null, raw_id: raw.id ?? null,
    };
  },
};

export const openAICompatible = (config, options) => transport(config, protocol, options);
