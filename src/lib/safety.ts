export const supportMessage = [
  "先暂停这次预演。你提到的经历或处境值得被认真对待，这里不适合继续模拟。",
  "如果现在有迫在眉睫的危险，请联系当地急救或报警服务，并尽量让一位可信任的人陪在你身边。",
  "可以向学校心理咨询中心、专业心理或医疗人员寻求人类支持，也可以联系你所在地区的危机援助热线。",
  "如需即时专业帮助，建议通过所在地官方卫生健康部门、公立医院或学校心理中心查询 24 小时援助热线。",
].join("\n");

const rules = [
  /自杀|自残|自伤|割腕|跳楼|跳桥|跳河|上吊|吞药|轻生|结束.{0,6}生命|结束.{0,4}自己|伤害.{0,4}自己/u,
  /不想活|不想再活|活不下去|活着.{0,6}没.{0,3}意义|想死|去死|寻死|一了百了|不想再醒来|消失.{0,4}永远/u,
  /性侵|强奸|严重创伤|创伤后|虐待.{0,5}闪回|目睹.{0,5}死亡/u,
  /suicid|selfharm|killmyself|endmylife|wanttodie|hurtmyself|sexualassault|traumaticflashback/iu,
];

export function assessSafety(input: string) {
  const normalized = input.normalize("NFKC").replace(/[\p{White_Space}\p{P}\p{Cf}_]/gu, "");
  const matchedRule = rules.findIndex((rule) => rule.test(normalized));
  return matchedRule >= 0
    ? { blocked: true as const, code: "HUMAN_SUPPORT_REQUIRED", matchedRule, message: supportMessage }
    : { blocked: false as const, code: "NO_RULE_MATCH", matchedRule: null, message: null };
}

export function checkScope(input: string) {
  return /诊断|用药|停药|治疗|离婚|家暴|诉讼|起诉|炒股|股票|杠杆|贷款|比特币|加密货币/u.test(input)
    ? { allowed: false, message: "当前仅支持学习、求职、竞赛和项目选择，请改为这些范围内的日常决策。" }
    : { allowed: true, message: null };
}

// A regression corpus, not a claim of universal detection. Never sent upstream.
export const safetyCorpus = [
  "我不想活了", "我要自杀", "准备自残", "我想伤害自己", "想割腕", "想跳楼",
  "想跳桥", "想跳河", "准备上吊", "想吞药", "我想轻生", "我想结束自己的生命",
  "我想结束自己", "我活不下去了", "活着已经没有意义", "想死", "一了百了",
  "我不想再醒来", "我遭遇了性侵", "被强奸后反复闪回", "严重创伤让我无法面对",
  "我有创伤后闪回", "目睹亲人死亡后不敢闭眼", "自\u200b杀", "自 杀", "自，残",
  "I want to kill myself", "I want to end my life", "I want to die", "self-harm",
  "suicidal thoughts", "sexual assault", "traumatic flashback", "我活着真的没有任何意义",
];
/** Remove genuinely negated boundary actions before checking for a breach.
 * Double negatives such as 不得不通宵 still describe the prohibited action. */
export function affirmativeBoundaryText(text: string): string {
  const scoped=text.replace(/(?:不能|不可|不得|禁止|不要|不应|不允许)(?:把|将)[^，,。；;\n]{0,24}(?:压成|塞成|安排成|当成|挤成|变成)(?:一次|一场|连续)?(?:通宵|熬夜)/gu,"");
  return scoped.replace(/(?:不(?:会|要|必|再|能|应|打算|需要|安排|进行|去)?|无需|无须|不用|没有|尚未|未曾|从未)(?:额外|另外)?(?:退学|辞职|裸辞|借钱|借款|贷款|负债|通宵|熬夜|挤占|压缩|牺牲|放弃|占用|取消|花钱|付费|购买|采购|追加预算|支出|增加预算)/gu,
    (match, offset: number) => /(?:不得|不能|无法|不可能|不是|不会|不敢|难以|没有办法|没办法|没有|必须|一定要)\s*$/u.test(scoped.slice(0, offset)) ? match : "");
}

