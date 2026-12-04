import { afterEach, expect, it, vi } from "vitest";
import { remainingFreeQuota, reserveFreeQuota } from "../src/lib/quota";
import { searchZhihu } from "../src/lib/zhihu";
import { activeZhihuCredential } from "../src/lib/zhihu-config";
import { simulationApi } from "../src/lib/runtime";
import { cases } from "../scripts/gate0/prototype";

afterEach(() => {vi.unstubAllEnvs();vi.unstubAllGlobals();});
it("并行开场只通过串行额度预留核验一次，避免重复预检导致单边假限额",async()=>{
  vi.stubEnv("ZHIHU_ACCESS_SECRET","synthetic-parallel-runtime-key");vi.stubEnv("ZHIHU_API_PROFILE","primary");
  vi.stubEnv("SIM_SIGNING_SECRET","synthetic-runtime-signing-secret-long-enough");
  let quotaCalls=0;
  vi.stubGlobal("fetch",vi.fn<typeof fetch>().mockImplementation(async url=>{
    if(String(url).includes('/quota'))return ++quotaCalls===1?Response.json({Code:0,Data:[{APIID:"zhihu_search",RemainingQuota:7}]}):new Response(null,{status:429});
    return Response.json({Code:0,Data:{Items:[]}});
  }));
  const bodies=await Promise.all([1,2].map(async n=>{
    const res=await simulationApi.start(new Request('http://localhost/api/sim/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:`quota-cold-${n}`,userConstraints:cases[n].constraints,prepareOnly:true})}));
    return res.json();
  }));
  expect(bodies.map(b=>b.sourceSearch.status)).not.toContain('rate_limited');
  expect(quotaCalls).toBe(1);
});
it("第二组知乎配置真实参与请求，切换配置不串用另一组余额",async()=>{
  vi.stubEnv("ZHIHU_ACCESS_SECRET","synthetic-primary-profile-key");
  vi.stubEnv("ZHIHU_ACCESS_SECRET_SECONDARY","synthetic-secondary-profile-key");
  vi.stubEnv("ZHIHU_API_PROFILE","primary");
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async(_url,init)=>{
    const second=new Headers(init?.headers).get("Authorization")==="Bearer synthetic-secondary-profile-key";
    return Response.json({Code:0,Data:[{APIID:"zhihu_search",RemainingQuota:second?2:5}]});
  });
  expect(await reserveFreeQuota("zhihu_search",3,fetcher)).toBe(true);
  vi.stubEnv("ZHIHU_API_PROFILE","secondary");
  expect(activeZhihuCredential()?.profile).toBe("secondary");
  expect(await reserveFreeQuota("zhihu_search",2,fetcher)).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(2);
  const searchFetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({Code:0,Data:{Items:[]}}));
  await searchZhihu("大学生黑客松复盘",{fetcher:searchFetcher});
  expect(new Headers(searchFetcher.mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer synthetic-secondary-profile-key");
  vi.stubEnv("ZHIHU_ACCESS_SECRET_SECONDARY","");
  expect(activeZhihuCredential()).toBeNull();
});
it("缓存配额会在每次尝试前预留，并发与重试不能重复使用同一余额", async () => {
  vi.stubEnv("ZHIHU_ACCESS_SECRET", "synthetic-quota-reservation-key");
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>Response.json({Code:0,Data:[{APIID:"zhida_openai",RemainingQuota:4}]}));
  const admitted=await Promise.all(Array.from({length:5},()=>reserveFreeQuota("zhida_openai",1,fetcher)));
  expect(admitted).toEqual([true,true,true,false,false]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("配额查询使用 Worker 支持的 manual，拒绝跟随带凭据重定向", async () => {
  vi.stubEnv("ZHIHU_ACCESS_SECRET", "synthetic-unit-test-key");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { Location: "https://example.invalid/" } }));
  expect(await remainingFreeQuota("zhihu_search", fetcher)).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]?.redirect).toBe("manual");
});
it("知乎来源重定向诚实降级，不读取重定向目标", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302 }));
  const result = await searchZhihu("大学生开发经历", { secret: "synthetic-test-key", fetcher });
  expect(result.zhihuEvidence).toEqual([]);
  expect(result.status).not.toBe("ok");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]?.redirect).toBe("manual");
});
