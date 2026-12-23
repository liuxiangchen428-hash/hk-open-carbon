import { transport, usage } from './http.mjs';

function message(m) {
  if (m.role === 'tool') return { role: m.role, tool_call_id: m.tool_call_id, content: m.content };
  if (!m.tool_calls?.length) return m;
  return { ...m, tool_calls: m.tool_calls.map(({ id, name, raw_arguments, args }) => ({
    id, type: 'function', function: { name, arguments: raw_arguments ?? JSON.stringify(args) },
  })) };
}

function streamFailure(code) {
  return Object.assign(new Error('Invalid event stream'), { code });
}

// Reassemble only choice zero after the HTTP body has been decoded as UTF-8.
function parseStream(text) {
  if (text.trimStart().startsWith('{')) return JSON.parse(text);

  const message = { content: '' };
  const calls = new Map();
  let id, model, usage, finish, done = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (data === '[DONE]') {
      done = true;
      break;
    }
    if (!data) continue;
    let event;
    try { event = JSON.parse(data); }
    catch { throw streamFailure('INCOMPLETE_STREAM'); }
    if (event.error != null) throw streamFailure('STREAM_ERROR');
    id ??= event.id;
    model ??= event.model;
    const choice = event.choices?.find(c => c.index === 0);
    usage = event.usage ?? choice?.usage ?? usage;
    if (!choice) continue;
    if (choice.finish_reason) finish = choice.finish_reason;
    const delta = choice.delta ?? {};
    if (delta.content != null) message.content += delta.content;
    if (delta.reasoning_content != null) {
      message.reasoning_content = (message.reasoning_content ?? '') + delta.reasoning_content;
    }
    for (const part of delta.tool_calls ?? []) {
      const call = calls.get(part.index) ?? { function: { arguments: '' } };
      if (!call.id && part.id) call.id = part.id;
      if (!call.function.name && part.function?.name) call.function.name = part.function.name;
      call.function.arguments += part.function?.arguments ?? '';
      calls.set(part.index, call);
    }
  }
  if (!done || !finish) throw streamFailure('INCOMPLETE_STREAM');
  message.tool_calls = [...calls.keys()].sort((a, b) => a - b).map(i => calls.get(i));
  return { id, model, usage, choices: [{ message, finish_reason: finish }] };
}

const protocol = {
  parseStream,
  interrupted: raw => ['insufficient_system_resource', 'aborted'].includes(raw?.choices?.[0]?.finish_reason),
  headers: (key) => ({ authorization: 'Bearer ' + key }),
  request(config, messages, tools, { temperature, max_tokens }) {
    return {
      model: config.model, messages: messages.map(message),
      [config.token_field ?? 'max_tokens']: max_tokens,
      ...(config.stream && { stream: true, stream_options: { include_usage: true } }),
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
