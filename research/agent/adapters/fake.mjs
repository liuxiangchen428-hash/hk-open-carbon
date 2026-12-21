export function fake(script) {
  const requests = [];
  return {
    requests,
    async complete(request) {
      const index = requests.length;
      requests.push(structuredClone(request));
      const item = typeof script === 'function' ? await script(request, index) : script[index];
      if (!item) throw new Error('Fake script exhausted');
      const { content = '', tool_calls = [], usage = { input_tokens: 1, output_tokens: 1 } } = item;
      return { message: { role: 'assistant', content, tool_calls }, tool_calls, usage,
        retries: [], model_returned: 'fake', raw_id: String(index) };
    },
  };
}
