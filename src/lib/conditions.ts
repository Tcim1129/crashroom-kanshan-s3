/** Extract only first-person assertions. Mentions of readers, customers, friends,
 * university names and hypothetical advice are not the author's circumstances. */
export function selfAssertions(excerpt: string): string[] {
    return excerpt.split(/[。！？!?；;\n]/u).map(s => s.trim()).filter(Boolean).flatMap(sentence => {
        const match = sentence.match(/(?:^|[，,：:])\s*(?:我(?:们)?|本人)([^。！？!?；;]{2,240})/u);
        if (match)
            return [sentence];
        if (/^(?:在职状态|白天上班|下班[、，,]|目前(?:在职|大[一二三四]|在读)|一个人|独自|单人)/u.test(sentence))
            return [sentence];
        return [];
    });
}
export function authorConditions(excerpt: string) {
    const assertions = selfAssertions(excerpt);
    const affirmative = assertions.join("；").replace(/(?:没有|不(?:是|在|用|靠|打算)?|并非|不再)[^，,；;]{0,24}/gu, "");
    const employed = assertions.find(s => /(?:我.{0,12}(?:在职|(?:还在|正在|仍在)?上班|下班|公司任职|工作了)|^在职状态|^白天上班)/u.test(s) && !/(?:不在|没有|已经辞职|已辞职|不再上班)/u.test(s));
    const student = assertions.find(s => /(?:我(?:是|目前|现在|在|读|就读|大)|^目前).{0,10}(?:在校|在读|大学生|本科生|研究生|大[一二三四]|研[一二三])|^我大[一二三四]/u.test(s) && !/毕业|不是|不再|当年|那时|曾经/u.test(s));
    const team = assertions.find(s => /我们.{0,12}(?:组|团队|两人|合作)|我.{0,12}(?:有队友|和.{1,8}(?:合伙|组队|合作))/u.test(s) && !/没有队友|不靠队友|没有团队/u.test(s));
    const solo = assertions.find(s => /一个人|独自|单人|没有队友|没有团队/u.test(s));
    const spare = assertions.find(s => /下班|业余|周末|课余|通勤/u.test(s));
    const fullTime = assertions.find(s => /(?:我.{0,12}(?:全职|脱产|裸辞))/u.test(s) && !/没有|不(?:是|能|打算|会)?(?:全职|脱产|裸辞)/u.test(s));
    const longTerm = assertions.find(s => /(?:做了|用了|持续|到现在|坚持).{0,10}(?:\d+|[一二两三四五六七八九十半]+)(?:个)?(?:月|年)/u.test(s));
    const sprint = assertions.find(s => /(?:24|48|72)小时|两天|两周/u.test(s));
    const support = excerpt.split(/[。！？!?；;\n]/u).map(s=>s.trim()).find(s=>/(?:老师|导师|学管|教练|培训|辅导)/u.test(s) && /(?:我|我们).{0,24}(?:请|报|找|有)|(?:老师|导师|学管|教练).{0,16}(?:帮我|给我|教我|替我)|专属.{0,6}学管/u.test(s) && !/没有|没请|不靠|没有报/u.test(s));
    return { assertions, affirmative, employed, student, team, solo, spare, fullTime, longTerm, sprint, support, durations: preparationDurations(excerpt) };
}

function chineseNumber(s:string):number {
    if(s==="半")return .5;
    if(/^\d+(?:\.\d+)?$/.test(s))return Number(s);
    const n:Record<string,number>={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
    if(s.includes("十")){const[a,b]=s.split("十");return(n[a]??1)*10+(n[b]??0);}
    return n[s]??0;
}

/** Explicit self-reported preparation duration, never an article date or a result. */
export function preparationDurations(excerpt:string) {
    return selfAssertions(excerpt).flatMap(quote=>{
        if(!/准备|打磨|复习|做真题|开始做|坚持|开发|持续|投入|备考|二战|花|用了|接下来/u.test(quote))return [];
        const monthRange=quote.match(/([一二三四五六七八九十\d]{1,2})月(?:到|至|—|-)\s*([一二三四五六七八九十\d]{1,2})月/u);
        if(monthRange){
            const a=chineseNumber(monthRange[1]),b=chineseNumber(monthRange[2]),months=b-a;
            if(a>=1&&b<=12&&months>0)return [{minDays:months*28,maxDays:(months+1)*31,label:`${monthRange[0]}（数月准备）`,quote:quote.slice(0,200)}];
        }
        const match=[...quote.matchAll(/((?:\d+(?:\.\d+)?|[一二两三四五六七八九十半]{1,3})(?:个)?(?:月|星期|周|天))/gu)].find(m=>{
            if(m[1].endsWith("月")&&/^\d+[号日]/u.test(quote.slice(m.index+m[0].length)))return false;
            if(m[1].endsWith("月")&&!m[1].includes("个")&&!/(?:用了|花了|持续|历时|准备了|接下来|坚持)\s*$/u.test(quote.slice(Math.max(0,m.index-8),m.index)))return false;
            return true;
        });
        if(!match)return [];
        const raw=match[1];const unit=raw.match(/月|星期|周|天/u)![0];
        const num=raw.replace(/个|月|星期|周|天/gu,"");
        const range=/^([两三四五六七八九])([三四五六七八九])$/u.exec(num);
        const min=range?chineseNumber(range[1]):chineseNumber(num),max=range?chineseNumber(range[2]):min;
        if(!min)return [];
        const factor=unit==="月"?30:unit==="天"?1:7;
        return [{minDays:min*factor,maxDays:max*factor,label:raw,quote:quote.slice(0,200)}];
    });
}
