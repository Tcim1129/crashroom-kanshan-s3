import type { Choice, DecisionOptions, RiskPremise, Run } from "./contracts";
import type { ResourceState, UserConstraints } from "./schemas";
import { spendingForbidden } from "./actions";
import { deriveBufferLevel } from "./analytics";
import { calendarLabel, observationLabel, deriveSimulationFacts, domainDetails, elapsedForAct, makeDecisionContext, stepCapacity, type ActionSpec, type DecisionContext, type GoalFacts } from "./decision-context";
export type ScenarioActBlueprint = {
    title: string;
    eventTime: string;
    elapsedDays: number;
    discoveredSignal: string;
    premise: string;
    openQuestion: string;
    choices: Choice[];
};
export type ScenarioEndingBlueprint = {
    observationTime:string;
    outlook:string;
    title: string;
    summary: string;
    tradeoff: string;
    gainsSummary: string;
    lossesSummary: string;
    stillUnknowns: string;
};
const clip = (s: string, n = 32) => s.length > n ? `${s.slice(0, n - 1)}…` : s;
export function buildSharedBaseline(c: UserConstraints, options: DecisionOptions) {
    const ctx = makeDecisionContext(c, options);
    return `同一起点：可投入 ${c.timeHours} 小时，预算上限 ¥${c.budgetCny}（按需使用）；本轮 ${ctx.windowDays} 天。${ctx.userFacts.length ? `用户已自述：${clip(ctx.userFacts.join("；"), 100)}。` : "已有进度未说明，不预设为零基础。"}底线：${clip(c.stopLoss, 64)}。两线共用这些条件与模拟假设，外部结果未知。`.slice(0, 320);
}
function actionFor(g: GoalFacts, act: number, capacity = Infinity): {
    operation: ActionSpec["operation"];
    hours: number;
    task: string;
} {
    const d = domainDetails(g.kind,g.label);
    const first = g.workHours === 0 && !g.hasArtifact;
    if (g.kind === "competition") {
        if (g.submitted)
            return { operation: "work", hours: 2, task: "整理已提交材料与尚待外部评审的问题" };
        if (g.hasArtifact && act >= 2 && capacity < 5 && capacity >= 1.5)
            return { operation: "deliver", hours: 1.5, task: "整理已有核心流程与运行说明，核对真实要求后提交当前版本" };
        if (g.hasArtifact && act === 3)
            return { operation: "deliver", hours: 3.5, task: "整理已有演示产物与说明，核对真实要求后完成阶段提交" };
        if (g.hasArtifact && g.workHours > 0)
            return { operation: "debug", hours: 5, task: "为现有原型做接口联调，记录并处理字段不一致问题" };
        if (g.hasArtifact)
            return { operation: "work", hours: 2, task: "核查已有原型的演示素材与提交清单，不重做已完成的联调" };
        return { operation: "build", hours: Math.min(5,capacity), task: "搭出一条可试跑的最小核心路径，不扩展完整功能" };
    }
    if (g.kind === "exam" || g.kind === "study")
        return { operation: "practice", hours: act === 3 ? 3.5 : 4, task: g.assessed ? /六级|四级/u.test(g.label)?"围绕已有模考的听力或阅读错因做定向补练":d.finish : d.first };
    if (g.kind === "research")
        return { operation: "research", hours: act === 3 ? 4 : 6, task: first ? d.first : act === 2 ? "复核实验参数、对齐基线，整理需向导师确认的偏差" : d.finish };
    if (g.kind === "job")
        return { operation: act === 3 && g.hasArtifact ? "deliver" : "apply", hours: act === 3 ? 2 : 4, task: first ? d.first : act === 2 ? "按岗位硬门槛修订简历，记录试题卡点与投递渠道" : d.finish };
    if (g.kind === "freelance")
        return { operation: act === 3 && g.hasArtifact ? "deliver" : act === 2 ? "feedback" : "work", hours: 4, task: act === 1 ? d.first : act === 2 ? "列出客户新增需求、验收标准与尾款节点，先核实再扩范围" : d.finish };
    if (g.kind === "promotion")
        return { operation: "prepare_review", hours: 8, task: act === 1 ? d.first : act === 2 ? "补齐一项工作成果的客观指标，对照书面评审要求" : d.finish };
    if (g.kind === "product")
        return { operation: act === 2 && !first ? "feedback" : "build", hours: act === 3 ? 4 : 6, task: first ? d.first : act === 2 ? "准备需求访谈并试着寻找真实使用者，回应仍未知" : d.finish };
    return { operation: "work", hours: 2, task: act === 1 ? d.first : d.finish };
}
function sampleTask(g: GoalFacts, operation: ActionSpec["operation"]) {
    if (operation === "deliver")
        return "只核对一个必交项，记录缺口，本步不视为已提交";
    if (operation === "debug")
        return "只重现一个接口报错并保存日志，不宣称整条链路已修好";
    if (g.kind === "exam" || g.kind === "study")
        return "只做一道代表题并记下错因，不视为整套模考";
    if (g.kind === "research")
        return "只核对一个实验参数或一条材料规则，记下待问问题";
    if (g.kind === "job")
        return "只核对一个岗位门槛或改一段简历，不视为已投递";
    if (g.kind === "freelance")
        return "只列出一个需客户确认的验收边界，不承诺已交付";
    return "只试做一个局部步骤并记录卡点，不承诺完整产物";
}
function progressLine(g: GoalFacts) {
    const label = clip(g.label, 24);
    if (g.submitted)
        return `「${label}」已有提交记录，外部回应尚未知`;
    if (g.kind === "exam" || g.kind === "study")
        return g.assessed ? `「${label}」已有真题/模考记录，可依据错因继续` : `「${label}」${g.workHours ? "仅有局部练习记录，整套摸底尚未形成" : "当前基础尚未说明，需用练习核对"}`;
    if (g.hasArtifact)
        return `「${label}」已有可检查产物，${g.kind === "competition" ? "尚未提交" : "外部反馈仍待确认"}`;
    return `「${label}」${g.workHours ? "有局部试做记录，完整产物尚未形成" : "本轮尚未新增投入"}`;
}
export function buildScenarioAct(c: UserConstraints, options: DecisionOptions, act: number, r: ResourceState, history: Run["history"], activePremise?: RiskPremise, context?: DecisionContext): ScenarioActBlueprint {
    const ctx = context ?? makeDecisionContext(c, options), facts = deriveSimulationFacts(ctx, history);
    const last = history.at(-1)?.choice;
    const lastSide = last?.targetSide === "optionA" || last?.targetSide === "optionB" ? last.targetSide : undefined;
    const lastGoal = lastSide ? facts[lastSide] : undefined;
    const eventTime = calendarLabel(ctx, act, history);
    const stateLine = [progressLine(facts.optionA), progressLine(facts.optionB)].join("；");
    const title = act === 1 ? `起点：先做哪一步，拿到哪一种信息？` : act === 3 ? `第 ${elapsedForAct(ctx, act) + 1} 天收口：按已有产物决定提交、补练或暂停` : last?.intent === "pause" ? "中段：暂缓了加码，下一步从现有事实出发" : lastGoal?.kind === "competition" ? "中段：已有原型的接口联调与提交边界" : lastGoal?.kind === "exam" ? (/六级|四级/u.test(lastGoal.label)?"中段：核对听力短板与阅读错因，保留已做的练习":"中段：核对代表任务的基础差距，保留已做的练习") : lastGoal?.kind === "research" ? "中段：实验指标与论文基线对不上，先找偏差" : lastGoal?.kind === "job" ? "中段：目标岗位的硬门槛与试题卡点" : lastGoal?.kind === "freelance" ? "中段：客户验收边界与新增需求需要对齐" : "中段：投入已留下记录，外部反馈仍需核对";
    const signal = act === 1 ? `用户自述起点：${ctx.userFacts.length ? clip(ctx.userFacts.join("；"), 140) : "已有基础未说明，未假定你从零开始"}。` : last?.intent === "pause" ? `你暂缓了加码，保留了当时剩余资源；外部日程继续推进。${clip(stateLine, 140)}` : `${clip(stateLine, 155)}。`;
    const relevantInfluences=(ctx.evidenceInfluences??[]).filter(i=>!lastSide||i.side===lastSide);
    const shared = `共用模拟设定（非原帖事实）：${clip((ctx.sharedEvents??[]).filter(e=>!lastSide||e.side===lastSide).map(e=>e.text).join("；")||ctx.sharedAssumptions.join("；"),180)}。`;
    const setup=act===1
      ? `两边的截止都在往前走。你可以先把「${clip(options.optionA,24)}」缩成一个可检查的局部，也可以先给「${clip(options.optionB,24)}」留下限时作答或试做记录。现在还没有依据替你判定哪边一定值得。`
      : last?.intent==="pause"
      ? "上一段暂缓了加码，已完成的事没有撤销；但约定的日历时段已经过去。现在仍要从手里实际保留的东西重新选一步。"
      : act===3
      ? `来到本轮最后一个时段。${lastGoal?.kind==="exam"?"前两步已经留下练习与错因记录，接下来只补一处可复查的问题，不把练过当成已经通过。":lastGoal?.hasArtifact?"手里已经有可检查的阶段产物。可以整理现有版本并尝试提交，也可以守住余量；真实材料要求和外部认可仍需核对。":"现有记录还不等于可交付产物，不能在截止前凭空补成完整成果。"}`
      : lastGoal?.kind==="exam"
      ? "上一幕的作答与批改已经留下记录。这一段先把最耗时或仍不清楚的一处单独拿出来复查，避免只对完答案就翻篇；另一侧的准备不会因此自动完成。"
      : lastGoal?.kind==="competition"
      ? "你重新检查上一幕的最小路径。在这条共用的模拟设定里，一项边界输入需要复查：它值得继续处理，还是先把时间留给另一侧的基础摸底？已经搭出的部分保留，不从零重来。"
      : `你把上一幕「${clip(last?.text??"局部试做",70)}」留下的记录重新打开。眼下要处理的是一个具体卡点，尚不能据此宣布外部结果。`;
    const premise=`（模拟情景）${eventTime}；整体目标跨度 ${c.horizonDays??ctx.windowDays} 天，本轮观察 ${ctx.windowDays} 天。${setup}${act===1&&ctx.userFacts.length?`保留你的自述：${clip(ctx.userFacts.join("；"),100)}。`:""}${act>1?`${clip(stateLine,130)}。`:""}${shared}${c.topConcern?`你仍顾虑「${clip(c.topConcern,45)}」。`:""}模拟记录不等于现实已发生。`.slice(0,600);
    const choices: Choice[] = [];
    const calendarCapacity = stepCapacity(ctx, act, c.dailyHours, history);
    for (const side of ["optionA", "optionB"] as const) {
        const g = facts[side], other = facts[side === "optionA" ? "optionB" : "optionA"], a = actionFor(g, act, calendarCapacity);
        if (r.timeHours <= 0)
            continue;
        const available = Math.max(0.25, r.timeHours - (3 - act) * 0.25);
        const hours = Math.min(r.timeHours, available, a.hours, calendarCapacity);
        if (hours <= 0)
            continue;
        const sample = hours < a.hours;
        const operation = sample && a.operation === "deliver" ? "verify" : a.operation;
        const task = sample ? sampleTask(g, a.operation) : a.task;
        const money = 0; // No testing purchase is implied by a generic debugging action.
        const next = deriveBufferLevel(c, { timeHours: r.timeHours - hours, budgetCny: r.budgetCny - money });
        const operationWork:Record<ActionSpec["operation"],string>={build:"搭建与自测最小核心路径",debug:"复现边界输入、排查字段问题并复测",practice:"限时作答、批改与复查已有错因",research:"复现实验、核对参数并整理记录",apply:"核对岗位、修改材料与试做题目",deliver:"整理已有产物与说明、核对要求并提交",feedback:"整理待确认问题与反馈记录，不预设对方回应",prepare_review:"整理成果、核对指标与材料",verify:"查阅依据与小步核对",work:"完成本步明确列出的任务并留记录",pause:"保留现状"};
        const costReason = `预留 ${hours} 小时用于${sample ? "局部试做与记录" : operationWork[operation]}；使用现有资源，¥0 支出。`;
        choices.push({ id: side === "optionA" ? "focus" : "focus_b", targetSide: side, label: `${clip(g.label, 28)}：${task}${money ? `（测试额度 ¥${money}）` : ""}`.slice(0, 140), detail: sample ? "当前余量只够局部验证，不能据此宣称完成整项任务。" : "完成范围限定在本步；现实结果仍需验证。", actionSpec: { operation, scope: sample ? "sample" : operation === "deliver" ? "finish" : "stage" }, ...(activePremise ? { premiseId: activePremise.id } : {}), opportunityCost: `这段时间未用于「${clip(other.label, 30)}」；其已有进度保留，反馈窗口继续变化。`, resourceDelta: { timeHours: -hours, budgetCny: money ? -money : 0, preparation: `模拟${sample ? "局部记录" : "本步产物"}：${task}`, fallback: next === "警戒" ? "受挤压" : "保留", reason: next === "警戒" ? `${costReason}（本步后余量进入警戒区）` : costReason } });
    }
    const probeH = Math.min(r.timeHours, 1, calendarCapacity);
    choices.push({ id: "verify", targetSide: "hold", actionSpec: { operation: "verify", scope: "sample" }, label: probeH ? "小步核对本幕待确认前提，记录一条可观察依据" : "只整理已有未知，不新增验证任务", detail: "核对发生在模拟中，不能替代现实留证。", ...(activePremise ? { premiseId: activePremise.id } : {}), opportunityCost: "本幕不形成两边的完整产物，外部窗口仍在变化。", resourceDelta: { timeHours: probeH ? -probeH : 0, budgetCny: 0, preparation: probeH ? "模拟安排一次前提核对，现实仍待确认" : "记录已有未知，未新增核对", fallback: r.fallback, reason: `预留 ${probeH} 小时用于最小试做、查阅与记录，¥0 支出。` } });
    choices.push({ id: "pause", targetSide: "hold", actionSpec: { operation: "pause", scope: "sample" }, label: act === 3 && [facts.optionA, facts.optionB].some(g => g.kind === "competition" && !g.submitted) ? "放弃本轮最终提交，保留现有产物与剩余资源" : "先暂停新增投入，守住原有底线", detail: "已经完成的事保留，暂停不代表撤销此前投入。", opportunityCost: "不再新增产出，外部日程与未解问题不会自动暂停。", resourceDelta: { timeHours: 0, budgetCny: 0, preparation: "暂停加码；未完成的提交与核对不视为完成", fallback: r.fallback, reason: "本幕零新增消耗（0 小时 · ¥0），原有投入无法退回。" } });
    return { title: title.replace(/第 \d+ 天/u, `第 ${elapsedForAct(ctx, act, history) + 1} 天`).slice(0, 100), eventTime, elapsedDays: elapsedForAct(ctx, act, history), discoveredSignal: signal.slice(0, 220), premise, openQuestion: activePremise?.statement ?? `哪一条尚未知的条件，会改变你对这两种做法的投入？`, choices };
}
export function buildScenarioEnding(c: UserConstraints, options: DecisionOptions, history: Run["history"], after: ResourceState, unknownPremiseCount: number, checkedCount: number, context?: DecisionContext): ScenarioEndingBlueprint {
    const ctx=context??makeDecisionContext(c,options),facts=deriveSimulationFacts(ctx,history);
    const gs=[facts.optionA,facts.optionB];
    const squeezed=deriveBufferLevel(c,after)==="警戒";
    const observationTime=observationLabel(ctx);
    const gainsSummary=gs.map(g=>{
        const label=clip(g.label,24);
        if(!g.workHours)return `「${label}」本轮未新增投入${g.hasArtifact||g.assessed?"，自述已有基础保留":""}`;
        if(g.submitted)return `「${label}」模拟已提交当前产物：${clip(g.deliveryDescription??"已有版本",65)}；是否符合真实规则与外部结果未知`;
        if(g.assessed)return `「${label}」保留真题/练习与错因记录（${clip(g.records.at(-1)??"已有作答",65)}），投入${g.workHours}小时；不据此推断考试分数`;
        return `「${label}」保留${g.hasArtifact?"可检查的阶段产物":"局部试做记录"}，投入${g.workHours}小时`;
    }).join("；").slice(0,300);
    const lossesSummary=gs.map(g=>{
        const label=clip(g.label,24);
        if(g.kind==="competition"&&!g.submitted)return `「${label}」截至观察时点未提交${g.deadlineDays&&g.deadlineDays<=ctx.windowDays?"，本轮截止已到":"，尚有窗口但未演出后续动作"}，${g.hasArtifact?"已有产物保留":"本轮没有形成可交付产物"}`;
        if(!g.workHours)return `「${label}」这段窗口未安排验证，不能据此说原有基础为零或后续必败`;
        if(g.kind==="exam"&&!g.assessed)return `「${label}」尚无完整摸底，目标差距仍不明确`;
        return g.kind==="exam"?`「${label}」练习记录还不能证明真实分数或达到目标，下一步仍需现实验证`:`「${label}」仍需真实反馈，阶段产物不代表已获外部认可`;
    }).join("；").slice(0,300);
    const active=gs.filter(g=>g.workHours).sort((a,b)=>b.workHours-a.workHours)[0];
    const title=(active?.kind==="exam"?(active.assessed?"留下备考摸底与错因记录，考试结果未知":"留下备考小样，完整差距仍待核对"):active?.kind==="job"&&active.submitted?"模拟已投递求职材料，招聘回应未知":active?.kind==="product"?"留下产品试作，需求与收入待验证":active?.submitted?"已提交当前产物，外部结果未知":active?"留下阶段产物与待验证问题":"暂停新增投入，日历仍已推进")+(squeezed?" · 余量警戒区":"");
    const next=gs.filter(g=>g.deadlineDays&&g.deadlineDays>ctx.windowDays);
    const outlook=(next.length?next.map(g=>`「${clip(g.label,25)}」距截止还剩${g.deadlineDays!-ctx.windowDays}天，可在原总额度内重新安排尚未投入的${after.timeHours}小时${c.dailyHours?`，每天仍不超过${c.dailyHours}小时`:""}；没有自动完成后续准备`).join("；"):"本轮只观察到这个共同时间点；继续行动需要另定现实安排，不额外赠送时间。 ").slice(0,400);
    const unknownKinds:Record<GoalFacts["kind"],string>={competition:"真实参赛资格、提交要求与评审结果",exam:"真实作答水平与考试结果",research:"复现指标与外部研究反馈",job:"真实岗位门槛与招聘回应",freelance:"需求范围、验收标准与回款",product:"真实需求、持续使用意愿与付费依据",promotion:"评审标准与评审结果",study:"任务难度与现实学习效果",other:"目标要求与外部反馈"};
    const pending=[...new Set(gs.map(g=>g.kind==="exam"&&/考研|二战/u.test(g.label)?"目标专业报考资格、完整科目与录取结果":unknownKinds[g.kind]))].join("；");
    const stillUnknowns=`现实仍有${unknownPremiseCount}项自述前提待确认；模拟安排核对${checkedCount}次不等于现实已证实。${pending}仍待现实核对或反馈。`;
    const tradeoff=`${gainsSummary}。代价：${lossesSummary}`.slice(0,400);
    return {title,observationTime,outlook,summary:`${observationTime}。${gainsSummary}。${lossesSummary}`.slice(0,600),gainsSummary,lossesSummary,stillUnknowns,tradeoff};
}
