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

/**
 * Locate the sentence that actually poses the choice, then split it once.
 * - An explicit marker (纠结是 / 拿不定主意 / 犹豫) scopes the question to what follows it.
 * - Otherwise the last sentence that contains a connector is the question.
 * - Option B stops at the sentence end or a trailing reason clause (“，因为…”).
 * - Earlier adverbial “还是” (“我还是想…”) never becomes the split point.
 */
export function splitDecisionSentence(text: string): { left: string; right: string } | null {
  const marker = [...text.matchAll(/(?:在?纠结(?:的是|在于|是)?|拿不定主意|犹豫(?:的是|是)?)[：:，,\s]*(?:要不要|到底(?:是)?)?/gu)].at(-1);
  const scoped = marker?.index !== undefined ? text.slice(marker.index + marker[0].length) : text;
  const sentences = scoped.split(/[。！!？?；;]/u).map(s => s.trim()).filter(Boolean);
  const connector = /还是|\bvs\b\.?|或者/iu;
  const sentence = marker ? sentences.find(s => connector.test(s)) : [...sentences].reverse().find(s => connector.test(s));
  if (!sentence) return null;
  const kind = /还是/u.test(sentence) ? /还是/gu : /\bvs\b\.?/iu.test(sentence) ? /\bvs\b\.?/giu : /或者/gu;
  // Prefer the last connector whose left side is not a bare adverb (“我还是想”).
  const hits = [...sentence.matchAll(kind)];
  for (const hit of hits.reverse()) {
    const before = sentence.slice(0, hit.index).replace(/[，,\s]+$/u, "");
    const after = sentence.slice(hit.index! + hit[0].length).replace(/^[，,\s]+/u, "");
    let left = before;
    if (!marker) {
      left = before.split(/[，,]/u).filter(Boolean).at(-1) ?? before;
    } else if (/[，,]/u.test(before)) {
      const parts = before.split(/[，,]/u).map((s) => s.trim()).filter(Boolean);
      const tail = parts.at(-1) ?? before;
      const head = parts.slice(0, -1).join("，");
      const tailStartsChoice = /^(?:我(?:到底|究竟|该|想|要不要)?|到底|究竟|要不要|是(?!否))/u.test(tail);
      const headIsContext = /(?:家里|父母|导师|老板|对象|朋友|目前|现在|已经|最近|暑假|寒假|大[一二三四]|研[一二三]|工作|其实|本来|纠结|犹豫|和|跟)/u.test(head);
      if ((tailStartsChoice || headIsContext) && tail.replace(/^(?:我|到底|究竟|是|想)+/u, "").trim().length >= 2) {
        left = tail;
      }
    }
    const right = after.split(/[，,]\s*(?=因为|由于|但是|但|可是|不过|毕竟|主要是|家里|目前|现在|我|好焦虑|很焦虑|太焦虑|好迷茫|挺迷茫|不知道(?:怎么|该怎么)选|求建议|怎么办|纠结死了)/u)[0];
    if (left.replace(/^(?:我|到底|究竟|是)+/u, "").trim().length >= 2 && right.trim().length >= 2) return { left, right };
  }
  return null;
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
  const split = splitDecisionSentence(text);
  if (split) {
    // Background remains in userConstraints.decision. A choice names a future action,
    // rather than swallowing every earlier sentence and every completed task.
    const a = cleanPhrase(split.left)
      .replace(/^(?:我(?:到底|究竟|还是)?|大[一二三四]|研[一二三]|工作[一二三四五六七八九十\d]+年)[，,\s]*/u, "")
      .replace(/^(?:到底|究竟)?是(?!否)/u, "")
      .trim();
    const b = cleanPhrase(split.right);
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
  // Spoken parallel tasks without explicit "还是" (e.g. "下周五交黑客松，下个月考六级")
  const clauses = text.split(/[，,。；;！？!?]+/u).map((c) => cleanPhrase(c)).filter((c) => c.length >= 3 && c.length <= 42);
  const subjectClauses: Array<{ text: string; term: string; kind: ReturnType<typeof goalKind> }> = [];
  for (const clause of clauses) {
    const terms = subjectTerms(clause);
    if (!terms.length) continue;
    const kind = goalKind(clause);
    if (!subjectClauses.some((item) => item.term === terms[0] || (kind !== "other" && item.kind === kind))) {
      subjectClauses.push({ text: clause, term: terms[0], kind });
    }
    if (subjectClauses.length >= 2) break;
  }
  if (subjectClauses.length >= 2) {
    return {
      optionA: groundSubject(constraints.optionA?.trim() || subjectClauses[0].text, text).slice(0, 120),
      optionB: groundSubject(constraints.optionB?.trim() || subjectClauses[1].text, text).slice(0, 120),
    };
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
    const isExam=/六级|四级|考研|研究生|读研|考硕|考公|考编|考试|备考|期末/u.test(label);
    premises.push({id:`prem-${premises.length+1}`,statement:isExam?`我还没摸清「${clip(label,32)}」现在卡表做题的真实水平和薄弱点`:`我还没动手试跑「${clip(label,32)}」的最小一步，不清楚离能交付还差多少`,origin:"rule_baseline",relevance:"开演前建议先摸清这项，方便推演更贴近你的实际情况。",userStatus:"unknown"});
  }
  if(premises.length<3)premises.push({id:`prem-${premises.length+1}`,statement:`我还没把两边的任务按每天能腾出的时间排一遍，不确定会不会撞上底线（${clip(constraints.stopLoss,36)}）`,origin:"rule_baseline",relevance:"先算清最小一步大概要多久，再看会不会挤爆另一边的窗口。",userStatus:"unknown"});
  return premises;
}
