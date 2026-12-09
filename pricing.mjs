// USD per million tokens: [input, output, 30-minute cache write, 12-hour cache write, cache read]. short applies up
// to 272K input tokens; a request with more input is priced at the long rates as a whole.
// Source: OpenAI published Standard tier prices, https://developers.openai.com/api/docs/pricing. Update when prices
// change. gpt-5.5 and gpt-5.4 bill no cache writes, so theirs are listed at the input rate.
export const PRICES = {
 'gpt-6.2-astra': {short: [8, 40, 10, 20, 0.40], long: [16, 60, 20, 40, 0.80]},
 'gpt-6.2-sol':   {short: [2, 10, 2.5, 5, 0.10], long: [4, 15, 5, 10, 0.20]},
 'gpt-6.1-sol':   {short: [2, 10, 2.5, 5, 0.10], long: [4, 15, 5, 10, 0.20]},
 'gpt-6.1-terra': {short: [1, 5, 1.25, 2.5, 0.05], long: [2, 7.5, 2.5, 5, 0.10]},
 'gpt-6-astra':   {short: [10, 50, 12.5, 25, 1.00], long: [20, 75, 25, 50, 2.00]},
 'gpt-6-sol':     {short: [2, 10, 2.5, 5, 0.20], long: [4, 15, 5, 10, 0.40]},
 'gpt-6-luna':    {short: [0.10, 0.50, 0.125, 0.25, 0.01], long: [0.20, 0.75, 0.25, 0.50, 0.02]},
 'gpt-5.6-sol':   {short: [5, 30, 6.25, 12.5, 0.50], long: [10, 45, 12.5, 25, 1.00]},
 'gpt-5.6-terra': {short: [2, 12, 2.5, 5, 0.20], long: [4, 18, 5, 10, 0.40]},
 'gpt-5.6-luna':  {short: [0.20, 1.20, 0.25, 0.50, 0.02], long: [0.40, 1.80, 0.50, 1.00, 0.04]},
 'gpt-5.5':       {short: [5, 30, 5, 5, 0.50], long: [10, 45, 10, 10, 1.00]},
 'gpt-5.4':       {short: [2.5, 15, 2.5, 2.5, 0.25], long: [5, 22.5, 5, 5, 0.50]},
};
export const LONG_CONTEXT = 272000; // input tokens above which a request is priced at the long rates

// The API reports the dated snapshot that served a request, such as gpt-6.2-astra-2026-10-15; it is priced as its model.
const DATED = /-\d{4}-\d{2}-\d{2}$/;
export const modelOf = name => name?.replace(DATED, '');
// Unknown models are priced at the highest listed rates.
const ceiling = kind => [0, 1, 2, 3, 4].map(i => Math.max(...Object.values(PRICES).map(p => p[kind][i])));
const CEILING = {short: ceiling('short'), long: ceiling('long')};
export const priceOf = model => PRICES[model] ?? PRICES[modelOf(model)] ?? CEILING;
// The highest output price a call to the model can bill at, which is its long-context rate.
export const maxOutputPrice = model => Math.max(priceOf(model).short[1], priceOf(model).long[1]);

// USD per billable web search. Search content is billed as input tokens at the model's rates; opening a page is not
// a billable search.
export const WEB_SEARCH_PRICE = 0.01;

// Billable searches of one response. tool_usage reports them; when it is missing, each query of each search action
// is counted.
export const searchesOf = response => response.tool_usage?.web_search?.num_requests
 ?? (response.output ?? []).filter(i => i.type === 'web_search_call' && i.action?.type === 'search').reduce((n, i) => n + Math.max(1, i.action.queries?.length ?? 0), 0);

// Estimated USD cost of one API response. input_tokens includes the cached and cache-written tokens, and output_tokens
// includes the reasoning tokens. A compaction step is taken to be in the usage of the response it happens in, which
// OpenAI does not document.
export function costOf(response, requestedModel) {
 const u = response.usage ?? {}, d = u.input_tokens_details ?? {};
 const inputTokens = u.input_tokens ?? 0;
 const p = priceOf(response.model ?? requestedModel);
 const [input, output, write30m, write12h, read] = inputTokens > LONG_CONTEXT ? p.long : p.short;
 const cached = d.cached_tokens ?? 0, writes = d.cache_write_tokens ?? 0;
 const writes12h = d.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
 const uncached = Math.max(0, inputTokens - cached - writes);
 return (uncached * input + cached * read + (writes - writes12h) * write30m + writes12h * write12h + (u.output_tokens ?? 0) * output) / 1e6
  + searchesOf(response) * WEB_SEARCH_PRICE;
}
