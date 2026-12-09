import {test} from 'node:test';
import assert from 'node:assert/strict';
import {costOf, priceOf, maxOutputPrice, searchesOf, PRICES} from './pricing.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
const usage=(input,output,cached=0,writes=0,w12=0)=>({input_tokens:input,output_tokens:output,input_tokens_details:{cached_tokens:cached,cache_write_tokens:writes,cache_write_tokens_details:{ttl_30m_tokens:writes-w12,ttl_12h_tokens:w12}},output_tokens_details:{reasoning_tokens:0}});

test('prices uncached input, output, 30-minute cache writes and cache reads',()=>{
 const res={model:'gpt-6.2-astra',usage:usage(61000,2000,50000,10000)};
 close(costOf(res,'gpt-6.2-astra'),(1000*8+2000*40+10000*10+50000*0.40)/1e6);
});

test('12-hour cache writes are priced at their own rate',()=>{
 const res={model:'gpt-6.2-sol',usage:usage(300,0,0,300,200)};
 close(costOf(res,'gpt-6.2-sol'),(100*2.5+200*5)/1e6);
});

test('a request over 272K input tokens is priced at the long-context rates as a whole',()=>{
 const res={model:'gpt-6.2-astra',usage:usage(300000,1000,200000,0)};
 close(costOf(res,'gpt-6.2-astra'),(100000*16+200000*0.80+1000*60)/1e6);
 close(costOf({model:'gpt-6.2-astra',usage:usage(272000,0)},'gpt-6.2-astra'),272000*8/1e6);
});

test('a dated snapshot is priced as its model',()=>{
 assert.equal(priceOf('gpt-6.2-sol-2026-11-04'),PRICES['gpt-6.2-sol']);
 close(costOf({model:'gpt-6.2-sol-2026-11-04',usage:usage(1000,1000)},'gpt-6.2-sol'),(1000*2+1000*10)/1e6);
});

test('unknown models are priced at the highest listed rate',()=>{
 const maxOut=Math.max(...Object.values(PRICES).map(p=>p.short[1]));
 close(costOf({model:'gpt-unknown',usage:usage(0,1000)},'gpt-6.2-astra'),1000*maxOut/1e6);
});

test('the requested model is used when the response names none',()=>{
 close(costOf({usage:usage(1000,0)},'gpt-6-luna'),1000*0.10/1e6);
});

test('web searches add $0.01 each from tool_usage; opening pages adds nothing beyond tokens',()=>{
 const res={model:'gpt-6.2-astra',usage:usage(100,10),tool_usage:{web_search:{num_requests:3}},output:[
  {type:'web_search_call',action:{type:'search',queries:['a']}},{type:'web_search_call',action:{type:'open_page',url:'https://x.com'}}]};
 close(costOf(res,'gpt-6.2-astra'),(100*8+10*40)/1e6+0.03);
});

test('without tool_usage, each query of each search action is counted',()=>{
 const res={output:[
  {type:'web_search_call',action:{type:'search',queries:['a','b']}},
  {type:'web_search_call',action:{type:'search',query:'c'}},
  {type:'web_search_call',action:{type:'open_page',url:'https://x.com'}},
  {type:'web_search_call',action:{type:'find_in_page',url:'https://x.com',pattern:'y'}}]};
 assert.equal(searchesOf(res),3);
 assert.equal(searchesOf({output:[]}),0);
});

test('a response without usage costs only its searches',()=>{
 close(costOf({model:'gpt-6.2-astra',tool_usage:{web_search:{num_requests:1}}},'gpt-6.2-astra'),0.01);
});

test('the output limit is bounded at the long-context output price',()=>{
 assert.equal(maxOutputPrice('gpt-6.2-astra'),60);
 for(const [name,p] of Object.entries(PRICES)) assert.ok(maxOutputPrice(name)>=p.short[1],name);
});

test('models without cache write prices bill writes at the input rate',()=>{
 close(costOf({model:'gpt-5.5',usage:usage(1000,0,0,1000)},'gpt-5.5'),1000*5/1e6);
});
