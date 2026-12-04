import type { DecisionOptions, RiskPremise } from "./contracts";
import type { UserConstraints, ZhihuEvidence } from "./schemas";
import { buildEvidenceInfluences } from "./evidence-influence";
import { goalKind, subjectTerms } from "./decision-context";

function groundSubject(phrase:string,decision:string){
  if(subjectTerms(phrase).length)return phrase;
  const kind=goalKind(phrase);
  const candidates=subjectTerms(decision).filter(t=>goalKind(t)===kind);
  return candidates.length===1 ? `${phrase}（${candidates[0]}）` : phrase;
}

function clip(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).replace(/[，,、；;：:\s]+$/u, "")}…`;
}

function cleanPhrase(raw: string): string {
  return raw
    .replace(/^[，,、。；;：\s]+|[？?。！!，,；;\s]+$/gu, "")
    .replace(/^(?:到底|究竟|应该|该|要不要|是否|先|直接|干脆)\s*/u, "")
    .trim();
}

const categoryDefaults: Record<UserConstraints["category"], DecisionOptions> = {
  竞赛: { optionA: "集中推进竞赛最小可演示原型", optionB: "保住日常学习/考试节奏，仅核对竞赛门槛" },
  项目选择: { optionA: "推进新项目最小验证版", optionB: "稳住课程与实习准备，暂缓扩大开发" },
  求职: { optionA: "转向新岗位/机会冲刺准备", optionB: "稳妥守住当前备选与现有节奏" },
  学习: { optionA: "全力冲刺当前备考/学习目标", optionB: "保留并行验证机会，降低单押风险" },
};

export function extractDecisionOptions(constraints: Pick<UserConstraints, "decision" | "category" | "optionA" | "optionB">): DecisionOptions {
  if (constraints.optionA?.trim() && constraints.optionB?.trim()) {
    return {
      optionA: constraints.optionA.trim().slice(0, 120),
      optionB: constraints.optionB.trim().slice(0, 120),
    };
  }
  const text = constraints.decision.trim().replace(/\s+/g, " ");
  const splitMatch = text.match(/^(.{2,90}?)[，,\s]*(?:还是|或者|vs\.?|VS\.?|还是先|还是直接)[，,\s]*(.{2,90}?)[？?。！!]*$/u);
  if (splitMatch) {
    // Background remains in userConstraints.decision. A choice names a future action,
    // rather than swallowing every earlier sentence and every completed task.
    const left = splitMatch[1].split(/[。！!；;]/u).filter(Boolean).at(-1) ?? splitMatch[1];
    const actionTail = left.split(/[，,]/u).filter(Boolean).at(-1) ?? left;
    const a = cleanPhrase(actionTail).replace(/^(?:我|大[一二三四]|研[一二三]|工作[一二三四五六七八九十\d]+年)[，,\s]*/u, "").trim();
    const b = cleanPhrase(splitMatch[2]);
    if (a.length >= 2 && b.length >= 2) {
      return {
        optionA: groundSubject(constraints.optionA?.trim() || a,text).slice(0, 120),
        optionB: groundSubject(constraints.optionB?.trim() || b,text).slice(0, 120),
      };
    }
  }
  const ynMatch = text.match(/(?:要不要|是否|该不该)(.{2,70}?)[？?。！!]*$/u);
  if (ynMatch) {
    const a = cleanPhrase(ynMatch[1]);
    if (a.length >= 2) {
      return {
        optionA: (constraints.optionA?.trim() || a).slice(0, 120),
        optionB: (constraints.optionB?.trim() || `暂缓${a}，先核对现实条件`).slice(0, 120),
      };
    }
  }
  return {
    optionA: (constraints.optionA?.trim() || categoryDefaults[constraints.category].optionA).slice(0, 120),
    optionB: (constraints.optionB?.trim() || categoryDefaults[constraints.category].optionB).slice(0, 120),
  };
}

function stripNegatedRiskClauses(text: string): string {
  // Remove clauses where risk words are explicitly negated so we NEVER invert "没有赶工、熬夜" into "时间紧"!
  return text.replace(
    /(?:没有|没|从未|并未|并不|不是|不必|不用|无需|避免|不至于|没怎么|不曾)[^，,。；;！？!?]{0,24}/gu,
    "",
  );
}

export function buildRiskPremises(
  constraints: UserConstraints, options: DecisionOptions, evidence: ZhihuEvidence[],
  _aiTakeaways?: { id: string; takeaway: string }[],
): RiskPremise[] {
  const influences=buildEvidenceInfluences(constraints,options,evidence);
  const premises:RiskPremise[]=influences.map((i,index)=>({id:`prem-${index+1}`,statement:i.userQuestion,origin:"zhihu_excerpt",evidenceId:i.evidenceId,excerptQuote:i.quote,relevance:`${i.lesson}；${i.conditionCaveat}`.slice(0,180),userStatus:"unknown"}));
  for(const [side,label] of Object.entries(options)) {
    if(premises.length>=3)break;
    if(influences.some(i=>i.side===side))continue;
    const isExam=/六级|四级|考研|考试|备考|期末/u.test(label);
    premises.push({id:`prem-${premises.length+1}`,statement:isExam?`我还缺少「${clip(label,32)}」的限时作答与错因记录，当前薄弱环节尚不明确`:`我还没用最小试做核清「${clip(label,32)}」现有产物与最小交付的差距`,origin:"rule_baseline",relevance:"这是待用户核对的通用问题，没有匹配的来源片段时不挂靠知乎答主。",userStatus:"unknown"});
  }
  if(premises.length<3)premises.push({id:`prem-${premises.length+1}`,statement:`我还没把两边的实际任务按每天可投入时段排过，是否能守住底线（${clip(constraints.stopLoss,40)}）尚不明确`,origin:"rule_baseline",relevance:"先对最小任务测耗时，再比较留给另一侧的窗口，不把模拟预留当作现实核实。",userStatus:"unknown"});
  return premises;
}
