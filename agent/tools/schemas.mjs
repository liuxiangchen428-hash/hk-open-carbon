const policy = 'Report not_available or ambiguous to the user. Never substitute another answer.';
const text = { type: 'string', minLength: 1, pattern: '\\S' };
const positive = { type: 'number', exclusiveMinimum: 0 };
export const utilities = ['electricity-clp', 'electricity-hke', 'towngas', 'water'];

function define(name, purpose, properties, required = []) {
  return {
    name, description: `${purpose} ${policy}`,
    parameters: { type: 'object', properties, required, additionalProperties: false },
  };
}

export const schemas = [
  define('search_factors', 'Find reviewed series and years by category prefix, region or space-separated English or Traditional Chinese keywords. All terms must match. Narrow truncated searches.',
    { query: text, category: text, region: text }),
  define('get_factor', 'Look up a reviewed factor and its source. Provide either id alone or both series and year, never both forms. Use latest only when requested.',
    { id: text, series: text, year: { anyOf: [{ type: 'integer' }, { const: 'latest' }] } }),
  define('resolve_supply_area', 'Identify the electricity supplier from a recognised district or named supply area.',
    { place: text }, ['place']),
  define('estimate_usage_from_bill', 'Estimate total usage from a residential bill in Hong Kong dollars. Water includes sewage. Report ranges, gaps and assumptions.',
    { utility: { enum: utilities }, amount_hkd: positive, bill_months: positive }, ['utility', 'amount_hkd']),
  define('calculate_emissions', 'Calculate gas mass from a reviewed factor and matching activity. Only town gas permits conversion from megajoules.',
    { factor_id: text, activity_amount: { type: 'number', minimum: 0 }, activity_unit: text },
    ['factor_id', 'activity_amount', 'activity_unit']),
];
