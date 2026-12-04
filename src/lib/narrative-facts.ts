import type { Narrative, Run, Timeline } from "./contracts";
import { actWindow, deriveSimulationFacts, elapsedForAct, makeDecisionContext } from "./decision-context";

function number(raw:string){
  if(/^\d+$/.test(raw))return Number(raw);
  const d:Record<string,number>={零:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  if(raw.includes("十")){const[a,b]=raw.split("十");return(d[a]??1)*10+(d[b]??0);}return d[raw]??-1;
}

/** Pure check shared by generation and presentation. Old/local snapshots are
 * checked too; showing a snapshot never silently rewrites its frozen history. */
export function narrativeFactIssue(state:Timeline,run:Run,value:Pick<Narrative,"scene"|"tension">):string|null{
  const text=`${value.scene} ${value.tension}`;
  const total=state.premises?.filter(p=>p.userStatus!=="not_applicable").length??0;
  const unknown=state.premises?.filter(p=>p.userStatus==="unknown").length??0;
  for(const clause of text.split(/[。！？!?；;]/u)){
    const count=clause.match(/(\d+|[零一二两三四五六七八九十]+)\s*项(?:自述)?前提/u);
    if(count&&number(count[1])!==(/未确认|未.*核|待确认|尚未|仍.{0,5}未知/u.test(clause)?unknown:total))return "前提计数与固定记录不一致";
  }
  const context=state.decisionContext??makeDecisionContext(state.userConstraints,state.decisionOptions??{optionA:"当前目标",optionB:"另一目标"});
  const day=run.current?elapsedForAct(context,run.current.act)+1:context.windowDays;
  const slotEnd=run.current?actWindow(context,run.current.act).end:context.windowDays;
  const lastKnownDay=Math.max(context.windowDays,state.userConstraints.horizonDays??0,context.options.optionA.deadlineDays??0,context.options.optionB.deadlineDays??0);
  if(/截止之后的第|截止后第/u.test(text))return "叙事超出共同观察时点";
  for(const clause of text.split(/[。！？!?；;]/u)){
    for(const match of clause.matchAll(/第\s*(\d+|[一二三四五六七八九十]+)\s*天/gu)){
      const referencedDay=number(match[1]);
      if(referencedDay<=day)continue;
      const forecast=Boolean(run.current)&&/(?:若|如果|假如|可能|或许|预计|计划|将会|将要|要到|延后到|留到)/u.test(clause);
      const explicitWindow = new RegExp(`第\\s*${day}\\s*天(?:到|至)第?\\s*${slotEnd}\\s*天`, "u").test(clause)
        && /空格|时段|安排|分配|切成|可以|可用/u.test(clause)
        && !/已经|完成了|收到了|拿到了|结果已/u.test(clause);
      const upcomingWindow=(/(?:接下来|本幕|当前时段|这一段).{0,24}(?:到|至|安排|排到|分配)/u.test(clause)
        || /(?:到|至)第\s*(?:\d+|[一二三四五六七八九十]+)\s*天(?:结束)?前.{0,24}(?:只能|可以|安排|先选)/u.test(clause))
        && !/已经|完成了|收到了|拿到了|结果已/u.test(clause);
      const schedule=Boolean(run.current)&&referencedDay<=slotEnd&&(/(?:本幕|当前时段|这一段).{0,30}(?:排到|安排|跨|至|分配)/u.test(clause)||explicitWindow||upcomingWindow);
      if(referencedDay>lastKnownDay||(!forecast&&!schedule))return "叙事超出共同观察时点";
    }
  }
  const facts=deriveSimulationFacts(context,run.history);
  for(const goal of [facts.optionA,facts.optionB]){
    if(!goal.submitted||!goal.deliveryDescription)continue;
    if(/录屏提交|提交.{0,6}录屏/u.test(text)&&!/录屏|录一|录像/u.test(goal.deliveryDescription))return "提交媒介与实际动作不一致";
    if(/提交.{0,8}(?:公开链接|网站链接)|部署后提交/u.test(text)&&!/链接|部署|上线|网站/u.test(goal.deliveryDescription))return "提交媒介与实际动作不一致";
  }
  return null;
}

export function presentedNarrative(state:Timeline,run:Run):Narrative{
  const original=(run.current??run.ending)!.aiAdaptation;
  if(original.kind!=="model")return original;
  const issue=!original.scene.startsWith("（模拟情景）") ? "缺少模拟情景标记" : narrativeFactIssue(state,run,original);
  return issue?{kind:"rule_based",scene:run.current?.premise??run.ending!.summary,tension:run.current?.openQuestion??run.ending!.tradeoff,evidenceIds:[],notice:`AI 文案未通过事实复核（${issue}），以下使用固定行动记录；原存档保留。`}:original;
}
