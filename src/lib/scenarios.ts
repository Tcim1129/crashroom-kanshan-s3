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
    return `同一起点：可投入 ${c.timeHours} 小时，预算上限 ¥${c.budgetCny}（按需使用）；本轮 ${ctx.windowDays} 天。${ctx.userFacts.length ? `你的起点：${clip(ctx.userFacts.join("；"), 100)}。` : ""}底线：${clip(c.stopLoss, 64)}。首演与改选版从同一起点出发。`.slice(0, 320);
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
        return "先核对最关键的一项必交材料，把缺口补清";
    if (operation === "debug")
        return "先复现一个最卡的报错并留好日志";
    if (g.kind === "exam" || g.kind === "study")
        return "限时做一道代表题并记下错因";
    if (g.kind === "research")
        return "先核对一个核心参数或一条提交要求，记下待问问题";
    if (g.kind === "job")
        return "先核对一个岗位硬门槛，或改好简历里的关键一段";
    if (g.kind === "freelance")
        return "先拉出一条最容易扯皮的验收边界跟对方对齐";
    return "先试做最关键的一小步，把卡点记下来";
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
    const signal = act === 1 ? `起点条件：${ctx.userFacts.length ? clip(ctx.userFacts.join("；"), 140) : "按你填的时间与底线出发"}。` : last?.intent === "pause" ? `你先按兵不动保住了余量，但外面的截止日期照常往前走。${clip(stateLine, 140)}` : `${clip(stateLine, 155)}。`;
    const relevantInfluences=(ctx.evidenceInfluences??[]).filter(i=>!lastSide||i.side===lastSide);
    const shared = `本轮共用前提：${clip((ctx.sharedEvents??[]).filter(e=>!lastSide||e.side===lastSide).map(e=>e.text).join("；")||ctx.sharedAssumptions.join("；"),180)}。`;
    const setup=act===1
      ? `两边的截止都在往前走。你可以先把「${clip(options.optionA,24)}」缩成一个能动手试的最小步骤，也可以先给「${clip(options.optionB,24)}」做一次限时试水。先动哪边，看你想先摸清什么。`
      : last?.intent==="pause"
      ? "上一幕暂缓了加码，前面做完的都留着，但日历已经往前走了一段。接下来从手头现有的进度重新挑一步。"
      : act===3
      ? `来到本轮最后一段。${lastGoal?.kind==="exam"?"前两步已经留下真题练习和错因，这一步挑最卡的一处补一补，心里更有数。":lastGoal?.hasArtifact?"手里已经有了阶段版本，可以顺手整理提交，也可以先守住余量。":"目前还只有局部试做记录，距离完整交付还有一段路。"}`
      : lastGoal?.kind==="exam"
      ? "上一幕的作答和批改已经有了记录。这一段先把最耗时或最卡的一处拿出来深挖，别只对完答案就翻篇；另一边的事也还在等着。"
      : lastGoal?.kind==="competition"
      ? "你重新跑了一遍上一幕的最小路径，发现一个边界输入卡住了：是继续死磕修通它，还是先把时间匀给另一边做摸底？前面搭好的部分都在。"
      : `你接着上一幕「${clip(last?.text??"局部试做",70)}」往下推，眼下得先处理卡得最紧的那个点。`;
    const premise=`（模拟情景）${eventTime}；整体跨度 ${c.horizonDays??ctx.windowDays} 天，本轮先看前 ${ctx.windowDays} 天。${setup}${act===1&&ctx.userFacts.length?`你的现状：${clip(ctx.userFacts.join("；"),100)}。`:""}${act>1?`${clip(stateLine,130)}。`:""}${shared}${c.topConcern?`你最担心的还是「${clip(c.topConcern,45)}」。`:""}`.slice(0,600);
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
        const operationWork:Record<ActionSpec["operation"],string>={build:"搭建与自测最小核心路径",debug:"复现边界输入、排查字段问题并复测",practice:"限时作答、批改与复查已有错因",research:"复现实验、核对参数并整理记录",apply:"核对岗位、修改材料与试做题目",deliver:"整理已有产物与说明、核对要求并提交",feedback:"整理待确认的问题和反馈记录",prepare_review:"整理成果、核对指标与材料",verify:"查阅依据与小步核对",work:"完成本步明确列出的任务并留记录",pause:"保留现状"};
        const costReason = `预计花 ${hours} 小时${sample ? "先做一小步试水" : operationWork[operation]}，不用额外花钱。`;
        choices.push({ id: side === "optionA" ? "focus" : "focus_b", targetSide: side, label: `${clip(g.label, 28)}：${task}${money ? `（测试额度 ¥${money}）` : ""}`.slice(0, 140), detail: sample ? "手头余量只够先试一小步。" : "先把这一步落到纸面上。", actionSpec: { operation, scope: sample ? "sample" : operation === "deliver" ? "finish" : "stage" }, ...(activePremise ? { premiseId: activePremise.id } : {}), opportunityCost: `这段时间没给「${clip(other.label, 30)}」，那边暂时原地踏步。`, resourceDelta: { timeHours: -hours, budgetCny: money ? -money : 0, preparation: `${sample ? "先做小步试水" : "完成本步"}：${task}`, fallback: next === "警戒" ? "受挤压" : "保留", reason: next === "警戒" ? `${costReason}（做完余量会比较紧）` : costReason } });
    }
    const probeH = Math.min(r.timeHours, 1, calendarCapacity);
    choices.push({ id: "verify", targetSide: "hold", actionSpec: { operation: "verify", scope: "sample" }, label: probeH ? "先花点时间核清最关键的一件事" : "先停下来理一理手头的未知项", detail: "先摸清底数再决定往哪边加码。", ...(activePremise ? { premiseId: activePremise.id } : {}), opportunityCost: "两边都不会出大进度，时间窗口照常往前走。", resourceDelta: { timeHours: probeH ? -probeH : 0, budgetCny: 0, preparation: probeH ? "先把关键疑问核对清楚" : "整理手头还没摸清的点", fallback: r.fallback, reason: `花 ${probeH} 小时查资料、核对关键信息，不花钱。` } });
    choices.push({ id: "pause", targetSide: "hold", actionSpec: { operation: "pause", scope: "sample" }, label: act === 3 && [facts.optionA, facts.optionB].some(g => g.kind === "competition" && !g.submitted) ? "这轮先不硬交，保住现有进度和余量" : "这幕先按兵不动，守住底线和精力", detail: "前面做完的都留着，只是这轮不继续加码。", opportunityCost: "进度停在原地，外面的截止日期不会等你。", resourceDelta: { timeHours: 0, budgetCny: 0, preparation: "暂停加码，保留现有余量", fallback: r.fallback, reason: "不花时间也不花钱，先稳住节奏。" } });
    return { title: title.replace(/第 \d+ 天/u, `第 ${elapsedForAct(ctx, act, history) + 1} 天`).slice(0, 100), eventTime, elapsedDays: elapsedForAct(ctx, act, history), discoveredSignal: signal.slice(0, 220), premise, openQuestion: activePremise?.statement ?? `哪一条尚未知的条件，会改变你对这两种做法的投入？`, choices };
}
export function buildScenarioEnding(c: UserConstraints, options: DecisionOptions, history: Run["history"], after: ResourceState, unknownPremiseCount: number, checkedCount: number, context?: DecisionContext): ScenarioEndingBlueprint {
    const ctx=context??makeDecisionContext(c,options),facts=deriveSimulationFacts(ctx,history);
    const gs=[facts.optionA,facts.optionB];
    const squeezed=deriveBufferLevel(c,after)==="警戒";
    const observationTime=observationLabel(ctx);
    const gainsSummary=gs.map(g=>{
        const label=clip(g.label,24);
        if(!g.workHours)return `「${label}」这轮没加新投入${g.hasArtifact||g.assessed?"，原有基础还在":""}`;
        if(g.submitted)return `「${label}」已提交当前产物（${clip(g.deliveryDescription??"已有版本",65)}），静待外部反馈`;
        if(g.assessed)return `「${label}」投入 ${g.workHours} 小时，留下真题摸底和错因记录（${clip(g.records.at(-1)??"已有作答",65)}）`;
        return `「${label}」投入 ${g.workHours} 小时，做出了${g.hasArtifact?"可演示的阶段版本":"一份局部试做记录"}`;
    }).join("；").slice(0,300);
    const lossesSummary=gs.map(g=>{
        const label=clip(g.label,24);
        if(g.kind==="competition"&&!g.submitted)return `「${label}」这轮未提交${g.deadlineDays&&g.deadlineDays<=ctx.windowDays?"，截止已经到了":"，后面还有窗口但还没接着推"}`;
        if(!g.workHours)return `「${label}」这几天暂时没顾上，进度还停在原地`;
        if(g.kind==="exam"&&!g.assessed)return `「${label}」还没做完整计时摸底，离目标差多少还不清楚`;
        return g.kind==="exam"?`「${label}」练了几轮，真实考场分数还得实考才知道`:`「${label}」有了雏形，对方买不买账还得拿去真实碰一碰`;
    }).join("；").slice(0,300);
    const active=gs.filter(g=>g.workHours).sort((a,b)=>b.workHours-a.workHours)[0];
    const title=(active?.kind==="exam"?(active.assessed?"留下真题摸底和错因，心里有底了些":"先试了一小步，完整差距待摸清"):active?.kind==="job"&&active.submitted?"已投递求职材料，静待招聘回应":active?.kind==="product"?"做出了最小试作，需求待验证":active?.submitted?"已提交当前版本，静待外部回应":active?"留下了阶段进度，关键问题待核对":"这轮按兵不动，保住了时间和精力")+(squeezed?" · 余量警戒区":"");
    const next=gs.filter(g=>g.deadlineDays&&g.deadlineDays>ctx.windowDays);
    const outlook=(next.length?next.map(g=>`「${clip(g.label,25)}」离截止还有 ${g.deadlineDays!-ctx.windowDays} 天，手头还剩 ${after.timeHours} 小时可以接着排`).join("；"):"这一段彩排先到这里，接下来怎么安排看你手头的余量。").slice(0,400);
    const unknownKinds:Record<GoalFacts["kind"],string>={competition:"参赛资格、提交细则与评审结果",exam:"真实作答水平与考试结果",research:"复现指标与外部研究反馈",job:"真实岗位门槛与招聘回应",freelance:"需求范围、验收标准与回款",product:"真实需求、持续使用意愿与付费意愿",promotion:"评审标准与晋升结果",study:"任务难度与真实学习效果",other:"具体要求与外部反馈"};
    const pending=[...new Set(gs.map(g=>g.kind==="exam"&&/考研|二战/u.test(g.label)?"目标专业报考资格、完整科目与录取结果":unknownKinds[g.kind]))].join("；");
    const stillUnknowns=`还有 ${unknownPremiseCount} 件关键的事没摸清，${pending}得回到现实里核实。`;
    const tradeoff=`${gainsSummary}。代价：${lossesSummary}`.slice(0,400);
    return {title,observationTime,outlook,summary:`${observationTime}。${gainsSummary}。${lossesSummary}`.slice(0,600),gainsSummary,lossesSummary,stillUnknowns,tradeoff};
}
