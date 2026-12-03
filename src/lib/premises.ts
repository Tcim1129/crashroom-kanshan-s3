import type { DecisionOptions, RiskPremise } from "./contracts";
import type { UserConstraints, ZhihuEvidence } from "./schemas";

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
    const a = cleanPhrase(splitMatch[1]).replace(/^(?:我|大[一二三四]|研[一二三]|工作[一二三四五六七八九十\d]+年)[，,\s]*/u, "").trim();
    const b = cleanPhrase(splitMatch[2]);
    if (a.length >= 2 && b.length >= 2) {
      return {
        optionA: (constraints.optionA?.trim() || a).slice(0, 120),
        optionB: (constraints.optionB?.trim() || b).slice(0, 120),
      };
    }
  }
  const ynMatch = text.match(/(?:要不要|是否|该不该)(.{2,70}?)[？?。！!]*$/u);
  if (ynMatch) {
    const a = cleanPhrase(ynMatch[1]);
    if (a.length >= 2) {
      return {
        optionA: (constraints.optionA?.trim() || a).slice(0, 120),
        optionB: (constraints.optionB?.trim() || categoryDefaults[constraints.category].optionB).slice(0, 120),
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

type GroundedExtraction = {
  quote: string;
  statement: string;
  relevance: string;
};

function extractGroundedPremise(excerpt: string, options: DecisionOptions): GroundedExtraction | null {
  const cleaned = excerpt.replace(/\s+/g, " ").trim();
  const sentences = cleaned
    .split(/(?<=[。！？!?；;])/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
  const candidates = sentences.length > 0 ? sentences : [cleaned];

  // Evaluate ONLY the displayed candidate sentence(s) so matched terms are 100% present in the shown quote!
  const riskPatterns: {
    pattern: RegExp;
    build: (sideA: string, sideB: string) => { statement: string; relevance: string };
  }[] = [
    {
      pattern: /来不及|时间(?:很)?紧|时间不够|赶工|熬夜|通宵|排期紧|冲突|挤占|压缩|截止前赶|没时间/u,
      build: (a, b) => ({
        statement: `片段提及时间紧张或冲突压力；我在兼顾「${a}」与「${b}」时，也可能面临时间窗口被压缩的情况`,
        relevance: "该片段反映了实际执行中的时间挤压，可用于对照你当前可用时段是否留够余量。",
      }),
    },
    {
      pattern: /砍掉|范围太[大广]|返工|踩坑|集成(?:问题|阻力|卡|难)|跑不通|功能太多|只跑通最小|先跑通核心/u,
      build: (a) => ({
        statement: `片段提到需收窄范围或曾遇返工卡点；我的「${a}」最小核心边界目前也尚未跑通`,
        relevance: "对应原片段中的范围与集成经验，用来检查是否需先验证最小路径再扩范围。",
      }),
    },
    {
      pattern: /规则没看|硬门槛|门槛(?:很)?高|考点|大纲|报名条件|评审标准|被刷|没通过|不符合要求/u,
      build: (a, b) => ({
        statement: `片段涉及规则或门槛限制；我对「${a}」与「${b}」的书面硬性规则目前尚未逐项核实`,
        relevance: "提醒在投入资源前先核清外部硬性规则，避免因门槛遗漏导致无效消耗。",
      }),
    },
    {
      pattern: /没收到反馈|没有面试|简历石沉大海|没需求|没人用|反馈偏差|投递没回复|岗位少/u,
      build: (a) => ({
        statement: `片段提到外部真实反馈不及预期；在为「${a}」扩大投入前，我还没有拿到现实侧信号`,
        relevance: "对照片段中的市场/岗位反馈落差，确认是否应先做小范围试探。",
      }),
    },
    {
      pattern: /超支|花钱太多|费用(?:很)?高|预算不够|额外开销|踩坑花钱|报班后悔/u,
      build: (a) => ({
        statement: `片段提到隐性成本或预算压力；推进「${a}」时我可能也会遇到未计入的额外支出`,
        relevance: "对照原片段的开销经历，检查你的预算上限是否覆盖隐性花费。",
      }),
    },
  ];

  const sideA = options.optionA.slice(0, 14);
  const sideB = options.optionB.slice(0, 14);

  // Pass 1: Look for genuine affirmative risk/tradeoff statements in the displayed sentence
  for (const sent of candidates) {
    const affirmative = stripNegatedRiskClauses(sent);
    for (const rule of riskPatterns) {
      if (rule.pattern.test(affirmative)) {
        const built = rule.build(sideA, sideB);
        const quote = sent.length > 140 ? `${sent.slice(0, 136)}…` : sent;
        return { quote, ...built };
      }
    }
  }

  // Pass 2: Faithfully handle positive/smooth experiences (e.g., "准备时间很充裕，预算也足够，没有赶工") — NEVER invert!
  for (const sent of candidates) {
    if (/(?:时间|准备).{0,6}(?:充裕|充足|够用)|预算.{0,6}(?:充足|足够)|(?:过程|推进).{0,6}(?:很顺利|顺利)/u.test(sent)) {
      const quote = sent.length > 140 ? `${sent.slice(0, 136)}…` : sent;
      return {
        quote,
        statement: `该片段作者是在时间或资源相对充裕的前提下顺利推进的；而我目前未必具备同样充裕的条件`,
        relevance: "顺遂经历往往依赖较宽松的前提，用来核对你自己是否具备与片段作者相同的条件，而非假定必然紧张或必然顺利。",
      };
    }
  }

  // No direct, faithful support in the excerpt -> do NOT attach a fabricated zhihu_excerpt premise!
  return null;
}

export function buildRiskPremises(
  constraints: UserConstraints,
  options: DecisionOptions,
  evidence: ZhihuEvidence[],
  aiTakeaways?: { id: string; takeaway: string }[],
): RiskPremise[] {
  const takeawayMap = new Map((aiTakeaways ?? []).map((item) => [item.id, item.takeaway]));
  const premises: RiskPremise[] = [];
  const usedStatements = new Set<string>();

  for (const item of evidence.slice(0, 3)) {
    const extracted = extractGroundedPremise(item.excerpt, options);
    if (!extracted) continue;
    const aiTakeaway = takeawayMap.get(item.id)?.trim();
    const statement = aiTakeaway && aiTakeaway.length >= 8 && aiTakeaway.length <= 160
      ? aiTakeaway
      : extracted.statement;
    if (usedStatements.has(statement)) continue;
    usedStatements.add(statement);
    premises.push({
      id: `prem-${premises.length + 1}`,
      statement,
      origin: "zhihu_excerpt",
      evidenceId: item.id,
      excerptQuote: extracted.quote,
      relevance: extracted.relevance,
      userStatus: "unknown",
    });
    if (premises.length >= 2) break;
  }

  // Declarative baseline propositions so "符合我 / 不符合 / 还不清楚" has 100% unambiguous direction!
  const sideA = options.optionA.slice(0, 16);
  const sideB = options.optionB.slice(0, 16);
  const baselines: { statement: string; relevance: string }[] = [
    {
      statement: `我对「${sideA}」的硬性规则与最小可行边界，目前还没有用书面或实测材料核对清楚`,
      relevance: "若关键规则尚未核清，直接加大投入更容易在中途遭遇返工或范围超支。",
    },
    {
      statement: `如果在「${sideA}」与「${sideB}」之间分配当前时间，我的缓冲可能不足以稳住底线（${constraints.stopLoss.slice(0, 22)}）`,
      relevance: "用来检验并行投入或集中押注是否会逼近你的现实底线。",
    },
    {
      statement: constraints.topConcern
        ? `我最担心的「${constraints.topConcern}」，目前还缺少可观察的现实依据，主要停留在预判阶段`
        : `在投入更多时间前，我还缺少一条不超过 20 分钟、零预算就能拿到的现实小验证证据`,
      relevance: "帮助把抽象顾虑转化为下阶段最优先核对的具体现实条件。",
    },
  ];

  for (const base of baselines) {
    if (premises.length >= 3) break;
    if (usedStatements.has(base.statement)) continue;
    usedStatements.add(base.statement);
    premises.push({
      id: `prem-${premises.length + 1}`,
      statement: base.statement,
      origin: evidence.length > 0 ? "rule_baseline" : "ai_hypothesis",
      relevance: base.relevance,
      userStatus: "unknown",
    });
  }

  return premises;
}
