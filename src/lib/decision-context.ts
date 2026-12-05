import { z } from "zod";
import type { UserConstraints, ZhihuEvidence } from "./schemas";
import { buildEvidenceInfluences, evidenceInfluenceSchema } from "./evidence-influence";
export const goalKindSchema = z.enum(["competition", "exam", "research", "job", "freelance", "product", "promotion", "study", "other"]);
export type GoalKind = z.infer<typeof goalKindSchema>;
export const operationSchema = z.enum(["build", "debug", "practice", "research", "apply", "deliver", "feedback", "prepare_review", "verify", "work", "pause"]);
export const actionSpecSchema = z.strictObject({ operation: operationSchema, scope: z.enum(["sample", "stage", "finish"]) });
export type ActionSpec = z.infer<typeof actionSpecSchema>;
const goalSchema = z.strictObject({ label: z.string().max(120), kind: goalKindSchema, deadlineDays: z.number().int().positive().max(1825).optional(), hasArtifact: z.boolean(), assessed: z.boolean(), submitted: z.boolean() });
export const decisionContextSchema = z.strictObject({ userFacts: z.array(z.string().max(240)).max(8), windowDays: z.number().int().positive().max(1825), dailyHours: z.number().positive().max(16).optional(), options: z.strictObject({ optionA: goalSchema, optionB: goalSchema }), sharedAssumptions: z.array(z.string().max(240)).max(4), evidenceInfluences:z.array(evidenceInfluenceSchema).max(4).optional(),sharedEvents:z.array(z.strictObject({id:z.string().max(80),side:z.enum(["optionA","optionB"]),kind:z.literal("ai_assumption"),text:z.string().max(240),influenceIds:z.array(z.string().max(180)).max(4)})).max(2).optional() });
export type DecisionContext = z.infer<typeof decisionContextSchema>;
export type Goal = DecisionContext["options"]["optionA"];
export type GoalFacts = Goal & {
    workHours: number;
    checks: number;
    records: string[];
    effort: Partial<Record<ActionSpec["operation"], number>>;
    deliveryDescription?: string;
};
export type SimulationFacts = {
    elapsedDays: number;
    optionA: GoalFacts;
    optionB: GoalFacts;
};
type Options = {
    optionA: string;
    optionB: string;
};
type History = Array<{
    frame: {
        act: number;
        elapsedDays?: number;
    };
    choice: {
        intent: string;
        text: string;
        targetSide?: string;
        actionSpec?: ActionSpec;
        resourceDelta: {
            timeHours: number;
            budgetCny: number;
        };
    };
}>;
export function goalKind(text: string): GoalKind {
    if (/^(?:暂缓|暂停|先核对|先确认)/u.test(text))
        return "other";
    if (/外包|接单/u.test(text))
        return "freelance";
    if (/保研|科研|论文|导师|夏令营/u.test(text))
        return "research";
    if (/六级|四级|考研|研究生|读研|考硕|考公|考编|二战|期末|考试|备考/u.test(text))
        return "exam";
    if (/晋升|述职|主业|原岗位/u.test(text) && !/跳槽|创业公司|离职/u.test(text))
        return "promotion";
    if (/实习|求职|秋招|春招|校招|岗位|运营岗|产品岗|研发岗|技术岗|offer|签约|入职|跳槽|转岗|转行|创业公司|简历|投递/iu.test(text) && !/开发|做.{0,8}工具/u.test(text))
        return "job";
    if (/黑客松|hackathon|竞赛|比赛/iu.test(text))
        return "competition";
    if (/开发|产品|小程序|工具|网站|副业/u.test(text))
        return "product";
    if (/学习|刷题|课程/u.test(text))
        return "study";
    return "other";
}
function count(raw: string) {
    if (/^\d+$/.test(raw))
        return Number(raw);
    const d: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    if (raw.includes("十")) {
        const [a, b] = raw.split("十");
        return (d[a] ?? 1) * 10 + (d[b] ?? 0);
    }
    return d[raw] ?? 0;
}
export function subjectTerms(text: string) { return ["黑客松", "hackathon", "六级", "四级", "考研", "研究生", "读研", "二战", "秋招", "春招", "实习", "offer", "保研", "科研", "夏令营", "外包", "独立开发", "晋升", "期末"].filter(x => text.toLowerCase().includes(x)); }
function deadlineFor(label: string, decision: string) {
    const terms = subjectTerms(label);
    const clauses = decision.normalize("NFKC").split(/[，,。；;？?]/u);
    for (const clause of clauses) {
        if (!terms.some(t => clause.toLowerCase().includes(t)))
            continue;
        const m = clause.match(/([\d一二两三四五六七八九十]+)\s*天(?:后|内|冲|截止|时间|准备)/u) ?? clause.match(/(?:还有|剩|距.{0,12})\s*([\d一二两三四五六七八九十]+)\s*天/u);
        if (m) {
            const n = count(m[1]);
            if (n > 0 && n <= 1825)
                return n;
        }
    }
    return undefined;
}
export function makeDecisionContext(c: UserConstraints, options: Options, evidence:ZhihuEvidence[]=[]): DecisionContext {
    const userFacts = c.decision.split(/[。；;！!]/u).map(x => x.trim()).filter(x => /已经|已完成|已做|已有|目前|现有|最近|确认|基础/u.test(x)).slice(0, 8).map(x => x.slice(0, 240));
    const affirmative = c.decision.replace(/(?:尚未|还没|没有|未曾|未|没)[^，,。；;]{0,30}/gu, "");
    const buildDone = /(?:已经|已)(?:完成|有|搭好|跑通|做好).{0,20}(?:联调|原型|接口|核心|产品)|(?:接口|原型|联调).{0,8}(?:已完成|已跑通)/u.test(affirmative);
    const examDone = /(?:已做|已完成|已经做).{0,10}(?:真题|模考)|(?:最近|近期).{0,8}(?:模考|真题).{0,10}(?:分|目标)/u.test(affirmative);
    const buildGoalCount = Object.values(options).filter(label => ["competition", "product"].includes(goalKind(label))).length;
    const goals = Object.fromEntries(Object.entries(options).map(([key, label]) => {
        const kind = goalKind(label);
        const terms = subjectTerms(label);
        const related = affirmative.split(/[。；;]/u).filter(s => terms.some(t => s.toLowerCase().includes(t))).join("；");
        const hasArtifact = ["product", "competition"].includes(kind) ? buildDone && (buildGoalCount === 1 || /已完成|已经|已有/u.test(related)) : /已有.{0,12}(?:初稿|结果|简历|实验|论文)/u.test(related);
        const assessed = ["exam", "study"].includes(kind) && examDone;
        const submitted = /(?:已经|已)(?:正式)?(?:提交|投出|交付)/u.test(related);
        const candidates = subjectTerms(c.decision).filter(t => goalKind(t) === kind);
        const deadlineDays = deadlineFor(label, `${label}；${c.decision}`) ?? (candidates.length === 1 ? deadlineFor(candidates[0], c.decision) : undefined);
        return [key, { label, kind, hasArtifact, assessed, submitted, ...(deadlineDays ? { deadlineDays } : {}) }];
    })) as DecisionContext["options"];
    const deadlines = Object.values(goals).flatMap(g => g.deadlineDays ? [g.deadlineDays] : []);
    const windowDays = Math.min(14,c.horizonDays ?? (deadlines.length ? Math.min(...deadlines) : 14), ...(deadlines.length ? deadlines : [1825]));
    const evidenceInfluences=buildEvidenceInfluences(c,options,evidence);
    const sharedEvents=(["optionA","optionB"] as const).map(side=>({id:`shared-${side}`,side,kind:"ai_assumption" as const,text:`模拟假设·${goals[side].label.slice(0,28)}：${domainDetails(goals[side].kind,goals[side].label).friction}`.slice(0,240),influenceIds:evidenceInfluences.filter(i=>i.side===side).map(i=>i.id)}));
    return decisionContextSchema.parse({ userFacts, windowDays, ...(c.dailyHours ? { dailyHours: c.dailyHours } : {}), options: goals, sharedAssumptions:sharedEvents.map(e=>e.text),evidenceInfluences,sharedEvents });
}
export function actWindow(context:DecisionContext,act:number){
    const n=context.windowDays;
    const boundaries=n>=3?[0,Math.floor((n-1)/2),n-1,n]:[0,n/3,n*2/3,n];
    return {start:boundaries[Math.min(2,Math.max(0,act-1))],end:boundaries[Math.min(3,Math.max(1,act))]};
}
export function elapsedForAct(context: DecisionContext, act: number, _history?: History) {
    return Math.floor(actWindow(context,act).start);
}
export function stepCapacity(context: DecisionContext, act: number, dailyHours?: number, _history?: History) {
    if(!dailyHours)return Infinity;
    const w=actWindow(context,act);
    return Math.max(0,Math.floor(w.end*dailyHours*4)/4-Math.floor(w.start*dailyHours*4)/4);
}
function deadlinesAt(context:DecisionContext,elapsed:number){return Object.values(context.options).filter(g=>g.deadlineDays).map(g=>` / ${subjectTerms(g.label)[0]??g.label.slice(0,8)}${g.deadlineDays!<=elapsed?"本轮已到截止":`剩 ${g.deadlineDays!-elapsed} 天`}`).join("");}
export function calendarLabel(context: DecisionContext, act: number, _history?: History) {
    const w=actWindow(context,act),elapsed=Math.floor(w.start);
    return `第 ${elapsed+1} 天${context.windowDays<3?`·第${act}时段`:""}开始 · 本幕安排至第 ${Math.ceil(w.end)} 天结束${deadlinesAt(context,elapsed)}`;
}
export function observationLabel(context:DecisionContext){return `共同观察时点：第 ${context.windowDays} 天结束${deadlinesAt(context,context.windowDays)}`;}
export function inferActionSpec(text: string, intent: string, kind: GoalKind): ActionSpec {
    const scope = /一段|一题|单点|一个卡点|小步|局部|片段/u.test(text) ? "sample" : /提交|交付|收口|投出/u.test(text) ? "finish" : "stage";
    const checkOnly = /(?:只|仅).{0,8}(?:核对|查看|比对|记录)|(?:打开|查阅|阅读).{0,10}(?:规则|要求)/u.test(text);
    const operation = intent === "pause" ? "pause" : intent === "verify" ? "verify" : /放弃.{0,6}提交|不提交|不再提交/u.test(text) ? "pause" : isDeliveryAction(text) ? "deliver" : checkOnly ? "verify" : /搭出|搭建|从头构建|创建原型|拿下.{0,12}核心交互/u.test(text)?"build":/联调|排障|调试|修复|对齐.{0,8}字段|字段映射|改.{0,10}调用真实返回/u.test(text) ? "debug" : /真题|模考|复习|听力|阅读|刷题/u.test(text) ? "practice" : /实验|论文|科研|复现/u.test(text) ? "research" : /投递|简历|面试|岗位/u.test(text) ? "apply" : /晋升|述职/u.test(text) ? "prepare_review" : /访谈|客户|用户反馈|需求核对/u.test(text) ? "feedback" : /开发|原型|代码|搭建|上线|鉴权|核心交互/u.test(text) ? "build" : kind === "exam" ? "practice" : kind === "research" ? "research" : kind === "job" ? "apply" : "work";
    return { operation, scope: operation === "pause" ? "sample" : scope };
}
export function normalizeActionSpec(text:string,intent:string,kind:GoalKind,provided?:ActionSpec):ActionSpec{
    const inferred=inferActionSpec(text,intent,kind);
    if(!provided||provided.operation==="work"&&inferred.operation!=="work"||["debug","deliver"].includes(inferred.operation))return inferred;
    return provided;
}
/** Completing a submission is an explicit action, never a noun such as
 * "submission rules", "delivery checklist", or preparation for sending. */
export function isDeliveryAction(text: string) {
    const active = text.replace(/(?:不(?:再|会|去|打算)?|放弃|暂缓|准备)(?:提交|交付|投递|投出)[^，,。；;]*/gu, "");
    if(/^(?:提交|交付)(?:黑客松|竞赛|比赛|项目)(?:的)?(?:当前|已有|现有)(?:版本|作品|原型)$/u.test(active.trim()))return true;
    return /(?:完成|正式|立即|直接|然后|并|后|再)(?:了|最终|正式|录屏|最小|阶段)?(?:提交|交付|投出|投递)(?!规则|要求|清单|页面|材料|说明|入口|窗口)|(?:提交|投出|投递|交付)(?:当前|已有|本轮|原型|作品|简历|交付包|最小版本|至|给|到)|把.{1,16}(?:提交|投出|投递|交付)|发送.{0,8}(?:交付草稿|简历|交付包)/u.test(active);
}
export function deriveSimulationFacts(context: DecisionContext, history: History): SimulationFacts {
    const facts: SimulationFacts = { elapsedDays: 0, optionA: { ...context.options.optionA, workHours: 0, checks: 0, records: [], effort: {} }, optionB: { ...context.options.optionB, workHours: 0, checks: 0, records: [], effort: {} } };
    for (const record of history) {
        facts.elapsedDays = Math.ceil(actWindow(context,record.frame.act).end);
        const side = record.choice.targetSide;
        if (side !== "optionA" && side !== "optionB") {
            if (record.choice.intent === "verify" && Math.abs(record.choice.resourceDelta.timeHours) > 0) {
                facts.optionA.checks++;
                facts.optionB.checks++;
            }
            continue;
        }
        const g = facts[side], h = Math.abs(record.choice.resourceDelta.timeHours), spec = normalizeActionSpec(record.choice.text,record.choice.intent,g.kind,record.choice.actionSpec);
        g.workHours += h;
        g.effort[spec.operation] = (g.effort[spec.operation] ?? 0) + h;
        if (spec.operation === "pause")
            continue;
        if (spec.operation === "verify") {
            g.checks++;
        }
        if (h >= 0.25) {
            g.records.push(record.choice.text.slice(0, 120));
        }
        const threshold = g.kind === "competition" ? 5 : g.kind === "freelance" ? 3 : 4;
        if (["build", "research", "prepare_review", "work"].includes(spec.operation) && (g.effort[spec.operation] ?? 0) >= threshold)
            g.hasArtifact = true;
        if(spec.operation==="build"&&spec.scope!=="sample"&&h>=1)g.hasArtifact=true;
        if (spec.operation === "practice" && spec.scope !== "sample" && h >= 2)
            g.assessed = true;
        if (spec.operation === "deliver" && isDeliveryAction(record.choice.text) && g.hasArtifact && spec.scope === "finish" && h >= 0.5)
            { g.submitted = true;g.deliveryDescription=record.choice.text.slice(0,120); }
        if (spec.operation === "apply" && (g.effort.apply ?? 0) >= 2)
            g.hasArtifact = true;
    }
    return facts;
}
export function domainDetails(kind: GoalKind,label="") {
    if(kind==="exam"&&/考研|二战/u.test(label))return {artifact:"目标专业要求与代表题基础差距记录",first:"核对目标专业的公开要求并试做一项代表任务",friction:"跨专业报考条件和考试科目仍待核对，代表任务可能暴露基础差距；不预设所有专业都考同一科目",feedback:"目标专业公开要求与实际基础差距",finish:"围绕已观察的基础差距补练并整理记录，不推断录取结果",cost:"核对要求、试做代表任务和复盘"};
    const map = {
        competition: { artifact: "最小可演示原型", first: "搭出一条核心交互", friction: "已有演示在一项边界输入下可能暴露返工；真实资格、材料与提交要求仍未知，不新增赛制条款", feedback: "真实提交材料要求与外部评审反馈", finish: "整理已有产物与说明并提交当前版本", cost: "演示、说明与提交检查" },
        exam: { artifact: "真题作答与错因记录", first: "限时做真题并批改", friction: "听力或阅读等模块可能比预想耗时，需要用实际作答定位短板", feedback: "真实作答与目标之间的差距", finish: "围绕已记录错因补练并收口", cost: "作答、批改与错因复盘" },
        research: { artifact: "复现实验记录与一页结果", first: "复现一个关键实验并记下指标", friction: "复现指标可能与论文不一致，导师反馈有等待时间，夏令营材料规则仍待核对", feedback: "实验偏差与课题交付要求", finish: "整理实验图表和待向导师确认的问题", cost: "复现实验、整理参数与结果" },
        job: { artifact: "一份目标岗位简历与代表任务记录", first: "对照一个真实岗位核对门槛、修改简历并试做与该岗位匹配的代表任务", friction: "岗位硬门槛或任务追问可能超出准备范围，投递后的回应时间不可控", feedback: "岗位筛选要求与投递反馈", finish: "核查岗位条件后投出当前版本并记录", cost: "核对岗位、修改简历和代表任务试做" },
        freelance: { artifact: "需求边界、交付样例与验收清单", first: "核对客户需求并做一段交付样例", friction: "客户可能提出新增需求，验收标准或尾款节点不清会扩大无偿返工", feedback: "客户书面验收标准与付款节点", finish: "按已确认范围发送交付草稿并记录待确认项", cost: "阅读需求、试做样例与梳理验收" },
        product: { artifact: "一个可操作的产品草稿", first: "做一个最小可用流程", friction: "做出来后仍可能无人使用，需求和分发渠道需要另行检验", feedback: "潜在用户是否遇到这个问题及是否愿意尝试", finish: "固定最小版本并整理需求验证记录", cost: "开发、自测和需求访谈准备" },
        promotion: { artifact: "工作成果与评审差距清单", first: "对照评审要求整理一个已有工作成果", friction: "评审标准或名额可能改变，完成材料不代表必然晋升", feedback: "书面标准与成果证据是否对齐", finish: "整理成果材料与待确认评审问题", cost: "成果梳理、指标核对与材料准备" },
        study: { artifact: "一份练习或学习产物", first: "试做一项代表性练习并记录卡点", friction: "练习耗时或基础缺口可能与预想不同，需要按实测调整", feedback: "代表性任务的实际难度", finish: "整理练习记录与下一步问题", cost: "练习与复盘" },
        other: { artifact: "一份可检查的阶段记录", first: "做一项最小试验并记下过程", friction: "执行时可能遇到未确认的门槛或隐性耗时", feedback: "当前方案最依赖的一个现实条件", finish: "整理现有产物与未解问题", cost: "试做、核对与记录" },
    };
    return map[kind];
}
