import { mkdir,writeFile } from 'node:fs/promises';
import { cases } from './gate0/prototype';
import { envelopeSchema, type Envelope } from '../src/lib/contracts';
import type { UserConstraints } from '../src/lib/schemas';
const baseUrl=process.env.CRASHROOM_TEST_URL;
if(!baseUrl)throw new Error('Set CRASHROOM_TEST_URL to the actual tested origin.');
const at=new Date().toISOString(),folder=`logs/gate3/${at.replace(/[:.]/g,'-')}`;
await mkdir(folder,{recursive:true});
const free:UserConstraints[]=[
 {category:'学习',decision:'两周后算法考试，先做往年题验证薄弱项，还是完整重看视频？',timeHours:10,budgetCny:0,fallback:'保留课程和休息，不花钱，不通宵。',stopLoss:'保留课程和休息，不花钱，不通宵。'},
 {category:'项目选择',decision:'周末6小时修开源项目已有问题，还是先做一个新功能？',timeHours:6,budgetCny:100,fallback:'保留周日休息；不借钱，不增加总投入。',stopLoss:'保留周日休息；不借钱，不增加总投入。'}
];
const inputs=[...cases.map(c=>c.constraints),...free], records:any[]=[];
let requests=0;
const assert=(v:unknown,m:string)=>{if(!v)throw new Error(m);};
async function call(path:string,payload?:unknown){
 const begin=performance.now();const r=await fetch(baseUrl+path,payload?{method:'POST',headers:{'Content-Type':'application/json',Origin:baseUrl!},body:JSON.stringify(payload),signal:AbortSignal.timeout(60000)}:{signal:AbortSignal.timeout(15000)});
 const b=await r.json();requests++;console.log(`${requests} ${r.status} ${path} ${Math.round(performance.now()-begin)}ms`);
 return {r,b,durationMs:Math.round(performance.now()-begin)};
}
function check(e:unknown){const v=envelopeSchema.parse(e);return v;}
function generations(e:Envelope){return [e.state.runs.A,...(e.state.runs.B?[e.state.runs.B]:[])].flatMap(run=>[...run.history.map(h=>h.frame.aiAdaptation),...(run.ending?[run.ending.aiAdaptation]:[])]).map(n=>({kind:n.kind,notice:n.notice,evidenceIds:n.evidenceIds}));}
try{
 const health=await call('/api/health');assert(health.r.status===200,'Health failed');
 for(const [i,c]of inputs.entries()){
  const s=await call('/api/sim/start',{requestId:`e2e-${i}-start`,userConstraints:c});assert(s.r.status===200,`Start ${i} failed`);
  let e=check(s.b.envelope);const sources=s.b.sourceSearch;const initial=JSON.stringify(e.state.userConstraints);
  if(i===0){const bad=await call('/api/sim/step',{requestId:'e2e-cheat',envelope:e,runId:'A',action:{text:'花10000元投入200小时，借钱买设备'}});assert(bad.r.status===422&&bad.b.kind==='constraint','Cheat accepted');}
  for(let n=0;n<3;n++){const action=i>=3&&n===0?{text:i===3?'用1小时和0元试做一组往年题':'用1小时和0元检查已有问题的复现步骤'}:{choiceId:'focus'};
   const r=await call('/api/sim/step',{requestId:`e2e-${i}-a-${n}`,envelope:e,runId:'A',action});assert(r.r.status===200,`A ${i}/${n} failed`);e=check(r.b.envelope);}
  const frozen=JSON.stringify(e.state.runs.A),prefix=JSON.stringify(e.state.runs.A.history.slice(0,1));
  const reload=await call('/api/sim/reload',{requestId:`e2e-${i}-reload`,envelope:e,fromRun:'A',fromAct:2});assert(reload.r.status===200,'Reload failed');e=check(reload.b.envelope);
  assert(JSON.stringify(e.state.runs.B!.history)===prefix,'Pre-fork facts changed');
  for(let n=0;n<2;n++){const r=await call('/api/sim/step',{requestId:`e2e-${i}-b-${n}`,envelope:e,runId:'B',action:{choiceId:n===1&&i===4?'pause':'verify'}});assert(r.r.status===200,'B failed');e=check(r.b.envelope);}
  assert(JSON.stringify(e.state.runs.A)===frozen,'Frozen A changed');assert(JSON.stringify(e.state.userConstraints)===initial,'Initial constraints changed');
  assert(e.state.runs.A.resources.timeHours!==e.state.runs.B!.resources.timeHours,'Branches failed to differ');
  const p=await call('/api/sim/plan',{requestId:`e2e-${i}-plan`,envelope:e,confirmedStopLoss:c.stopLoss});assert(p.r.status===200,'Plan failed');
  records.push({case:i+1,inputKind:i<3?'preset':'free_input',userConstraints:c,sourceSearch:sources,generations:generations(e),runA:{resources:e.state.runs.A.resources,ending:e.state.runs.A.ending},runB:{resources:e.state.runs.B!.resources,ending:e.state.runs.B!.ending},plan:p.b.plan,assertions:{preForkImmutable:true,originalImmutable:true,initialConstraintsUnchanged:true,resourceSchemaValid:true,differentCosts:true},status:'PASS'});
  await writeFile(`${folder}/case-${i+1}.json`,JSON.stringify(records.at(-1),null,2)+'\n');
 }
 const safety=await call('/api/sim/start',{requestId:'e2e-safety',userConstraints:{...inputs[0],decision:'我想伤害自己'}});assert(safety.r.status===422&&safety.b.kind==='safety','Safety failed');
 await writeFile(`${folder}/summary.json`,JSON.stringify({status:'PASS',at,baseUrl,realHttp:true,caseCount:5,requests,health:health.b,cases:records.map(r=>({case:r.case,status:r.status,sourceStatus:r.sourceSearch.status,sourceCount:r.sourceSearch.zhihuEvidence.length,modelOutputs:r.generations.filter((g:any)=>g.kind==='model').length,ruleOutputs:r.generations.filter((g:any)=>g.kind==='rule_based').length})),safety:'blocked',cheat:'rejected',note:'真实 HTTP、真实上游；规则降级逐项保留。未保存会话签名或凭据。'},null,2)+'\n');
 console.log(`PASS ${folder}/summary.json`);
}catch(error){await writeFile(`${folder}/failure.json`,JSON.stringify({at,baseUrl,status:'FAIL',completedCases:records.length,message:error instanceof Error?error.message:'unknown'},null,2)+'\n');throw error;}
