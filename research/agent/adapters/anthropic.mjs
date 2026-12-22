import { transport, usage } from './http.mjs';

function conversation(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      if (!Array.isArray(out.at(-1)?.content) || out.at(-1)?.role !== 'user') {
        out.push({ role: 'user', content: [] });
      }
      out.at(-1).content.push({ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content });
    } else out.push({ role: m.role, content: m.blocks ?? m.content });
  }
  return out;
}

const protocol = {
  headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
  request(config, messages, tools, { temperature, max_tokens }) {
    return {
      model: config.model, system: messages[0].content, messages: conversation(messages), max_tokens,
      ...(temperature != null && { temperature }),
      ...(tools.length && { tools: tools.map(({ parameters, ...def }) => ({ ...def, input_schema: parameters })) }),
    };
  },
  response(raw) {
    const blocks = raw.content;
    const tool_calls = blocks.filter((b) => b.type === 'tool_use')
      .map(({ id, name, input }) => ({ id, name, args: input }));
    const content = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const u = raw.usage;
    return { message: { role: 'assistant', content, blocks, tool_calls }, tool_calls,
      usage: usage(u?.input_tokens + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0), u?.output_tokens,
        u?.output_tokens_details?.reasoning_tokens ?? u?.reasoning_tokens, u?.cache_read_input_tokens),
      finish_reason: raw.stop_reason ?? null,
      model_returned: raw.model ?? null, raw_id: raw.id ?? null };
  },
};

export const anthropic = (config, options) => transport(config, protocol, options);
