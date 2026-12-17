import test from 'node:test';
import assert from 'node:assert/strict';
import {pullResearchPage} from '../desktop/research-relay.mjs';
const config={publication:'https://central-comercial.ai.studio',local:'http://127.0.0.1:39300',key:'x'.repeat(32),after:'c-1'};
const batch={version:1,contacts:[{id:'c-2'}],nextCursor:'c-2',done:false};
test('transfer retries the same page after a local failure; cursor is offered after confirmation only',async()=>{
 let calls=[];
 const fetcher=async(url,options)=>{
   calls.push([String(url),options.redirect,options.headers.Authorization]);
   return new Response(JSON.stringify(calls.length%2===1?batch:{version:1,added:1,duplicate:0,rejected:0}),{status:calls.length===2?503:200});
 };
 await assert.rejects(()=>pullResearchPage({...config,fetcher}));
 const result=await pullResearchPage({...config,fetcher});
 assert.equal(result.after,'c-2');assert.equal(result.added,1);
 assert.deepEqual(calls[0],calls[2]);assert.ok(calls.every(c=>c[1]==='error'));
});
test('no credentials go to an untrusted hostname, and disabled publication is harmless',async()=>{
 let called=false;const fetcher=async()=>{called=true;return new Response(null,{status:401});};
 assert.deepEqual(await pullResearchPage({...config,publication:'https://untrusted.test',fetcher}),{available:false});
 assert.equal(called,false);
 assert.deepEqual(await pullResearchPage({...config,fetcher}),{available:false,reason:'no_autorizado'});
});
