/** Bounded real-provider benchmark. No calls without --live; no provider switch. */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import path from "node:path";
import { buildNarrativeRequest, narrativeMatchesFacts, generateActionPlanResult } from "../src/lib/model";
import { contractUserMessage, narrativeOutputSchema, parseModelJson } from "../src/lib/model-contract";
import { modelPolicy } from "../src/lib/model-policy";
import type { Timeline } from "../src/lib/contracts";

const option=(key:string,fallback:string)=>process.argv.includes(key)?process.argv[process.argv.indexOf(key)+1]:fallback;
const input=option("--input","output/release-review-20261205/frozen-inputs.json"),out=option("--out","output/release-review-20261205/benchmark");
type Sample={name:string;stage:string;state:Timeline;baselineContract:string};
let samples:Sample[]=JSON.parse(readFileSync(input,"utf8"));
if(samples.length>6||samples.some(s=>!s.baselineContract||!s.state))throw new Error("Expect at most six frozen samples with baseline contracts");
mkdirSync(out,{recursive:true});
if(process.argv.includes("--stress"))samples=samples.filter(s=>s.stage==="ending"&&s.name!=="hackathon").map(sample=>{
 const state=structuredClone(sample.state),run=state.runs.B!,record=run.history[2];state.activeRunId="B";
 state.runs.B={...run,history:run.history.slice(0,2),current:record.frame,resources:record.before,ending:null};return{...sample,stage:"stress-B-act3",state};
});
const selectedVariant=option("--variant","paired");
if(!["paired","supported","compact","balanced"].includes(selectedVariant))throw new Error("Unknown benchmark variant");
const jobs=samples.flatMap((sample,i)=>(selectedVariant==="paired"?(i%2?["compact","baseline"]:["baseline","compact"]):[selectedVariant]).map(variant=>({...sample,variant})));
const requestFor=(job:typeof jobs[number])=>{const request=buildNarrativeRequest(job.state,["compact","balanced"].includes(job.variant)?job.variant as "compact"|"balanced":"supported");return{...request,context:process.argv.includes("--stress")?{...request.context,uncompressedSnapshotForLoadTest:job.state}:request.context};};
const sizes=jobs.map(job=>{const request=requestFor(job);return{name:job.name,stage:job.stage,variant:job.variant,systemChars:request.instruction.length,dataChars:JSON.stringify(request.context).length,contractChars:(job.variant==="baseline"?job.baselineContract:request.structuralContract).length,priorActions:request.context.priorActions.length,runAHist:job.state.runs.A.history.length,runBHist:job.state.runs.B?.history.length??0};});
writeFileSync(path.join(out,"sizes.json"),JSON.stringify(sizes,null,2));
if(!process.argv.includes("--live")){console.log(JSON.stringify({live:false,callsPlanned:jobs.length+2,sizes}));process.exit(0);}
if(existsSync(".env.local"))loadEnvFile(".env.local");
if(!process.env.LLM_BASE_URL||!process.env.LLM_API_KEY||!process.env.LLM_MODEL)throw new Error("Configured application provider required; no Zhihu fallback in this benchmark");
const url=new URL(process.env.LLM_BASE_URL.replace(/\/+$/,"")+"/chat/completions");
if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash)throw new Error("Invalid provider URL");
const results:Record<string,unknown>[]=[];
const summarise=(body:Record<string,any>)=>({requestId:body.id,returnedModel:body.model,usage:body.usage??null,finishReason:body.choices?.[0]?.finish_reason});
async function run(job:typeof jobs[number]){
 const request=requestFor(job),contract=job.variant==="baseline"?job.baselineContract:request.structuralContract;
 const payload={model:process.env.LLM_MODEL,stream:false,messages:[{role:"system",content:request.instruction},{role:"user",content:contractUserMessage(request.context,contract)}],response_format:{type:"json_object"},temperature:0.3,max_tokens:2800,...(url.hostname==="ark.cn-beijing.volces.com"&&/^doubao-seed-/u.test(process.env.LLM_MODEL!)?{thinking:{type:"disabled"}}:{})};
 const start=performance.now();let headersElapsedMs:number|undefined;
 let row:Record<string,unknown>;
 try{
  const res=await fetch(url,{method:"POST",headers:{Authorization:`Bearer ${process.env.LLM_API_KEY}`,"Content-Type":"application/json"},redirect:"manual",signal:AbortSignal.timeout(modelPolicy.narrative.attemptMs),body:JSON.stringify(payload)});
  headersElapsedMs=Math.round(performance.now()-start);const body=await res.json();
  const elapsedMs=Math.round(performance.now()-start),raw=parseModelJson(body.choices?.[0]?.message?.content??"");
  const schema=narrativeOutputSchema(Boolean(job.state.runs[job.state.activeRunId]?.current)),parsed=schema.safeParse(raw);
  let issue="";const factsPass=parsed.success&&narrativeMatchesFacts(parsed.data,job.state,v=>issue=v);
  row={name:job.name,stage:job.stage,variant:job.variant,httpStatus:res.status,headersElapsedMs,elapsedMs,firstPass:Boolean(res.ok&&parsed.success&&factsPass),schemaPass:parsed.success,factsPass:parsed.success?factsPass:null,issue:parsed.success?issue:parsed.error.issues.map(i=>`${i.path.join(".")}: ${i.message}`),requestedModel:payload.model,...summarise(body),output:raw};
 }catch(error){row={name:job.name,stage:job.stage,variant:job.variant,headersElapsedMs,elapsedMs:Math.round(performance.now()-start),firstPass:false,errorType:error instanceof Error?error.name:"unknown"};}
 results.push(row);writeFileSync(path.join(out,`${job.name}-${job.stage}-${job.variant}.json`),JSON.stringify(row,null,2));console.log(JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k])=>k!=="output"))));
}
const queue=[...jobs];await Promise.all([0,1].map(async()=>{while(queue.length)await run(queue.shift()!);}));
for(const sample of process.argv.includes("--skip-plans")?[]:samples.filter(s=>s.stage==="ending"&&s.name!=="hackathon")){
 const calls:unknown[]=[],start=performance.now();
 const outcome=await generateActionPlanResult(sample.state,async(input,init)=>{const begin=performance.now(),res=await fetch(input,init),headersElapsedMs=Math.round(performance.now()-begin),body=await res.clone().json();calls.push({httpStatus:res.status,headersElapsedMs,elapsedMs:Math.round(performance.now()-begin),...summarise(body)});return res;});
 const row={name:sample.name,stage:"plan",variant:"production",elapsedMs:Math.round(performance.now()-start),firstPass:outcome.ok&&calls.length===1,accepted:outcome.ok,calls,outcome};results.push(row);writeFileSync(path.join(out,`${sample.name}-plan.json`),JSON.stringify(row,null,2));console.log(JSON.stringify({name:sample.name,stage:"plan",elapsedMs:row.elapsedMs,accepted:outcome.ok,calls}));
}
writeFileSync(path.join(out,"summary.json"),JSON.stringify({note:"Six late-stage contexts per variant; one attempt each. Timing includes complete body reads. Small sample, not a latency/quality guarantee.",results},null,2));
