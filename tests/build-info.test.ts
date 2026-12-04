import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBuildInfo, sourceFingerprint } from "../scripts/build-info.mjs";
import { GET } from "../src/app/api/health/route";
const folders:string[]=[];
afterEach(()=>{vi.unstubAllEnvs();for(const folder of folders.splice(0)){if(path.dirname(path.resolve(folder))!==path.resolve(tmpdir())||!path.basename(folder).startsWith("crashroom-build-info-"))throw new Error("Unexpected cleanup target");rmSync(folder,{recursive:true,force:true});}});
const fixture=()=>{const root=mkdtempSync(path.join(tmpdir(),"crashroom-build-info-"));folders.push(root);mkdirSync(path.join(root,"src"));writeFileSync(path.join(root,"src","index.ts"),"export const value=1;");writeFileSync(path.join(root,"package.json"),'{"version":"0.0.0"}');return root;};
describe("可核对的构建身份",()=>{
 it("新源文件参与指纹，dotenv 不参与；归档不伪造 Git 提交",()=>{
  const root=fixture(),first=sourceFingerprint(root);writeFileSync(path.join(root,".env.local"),"EXAMPLE_SECRET=synthetic-test-only");expect(sourceFingerprint(root)).toBe(first);
  writeFileSync(path.join(root,"src","new.ts"),"export const untracked=true;");expect(sourceFingerprint(root)).not.toBe(first);
  const info=createBuildInfo(root);expect(info.commit).toBeNull();expect(info.dirty).toBeNull();expect(info.sourceSha256).toHaveLength(64);
 });
 it("源码包保留脏快照身份，修改包内代码后不再冒用其 commit",()=>{
  const root=fixture(),sourceSha256=sourceFingerprint(root);writeFileSync(path.join(root,"release-source.json"),JSON.stringify({commit:"a".repeat(40),dirty:true,sourceSha256}));
  expect(createBuildInfo(root)).toMatchObject({commit:"a".repeat(40),dirty:true,sourceSha256});
  writeFileSync(path.join(root,"src","index.ts"),"export const changed=true;");expect(createBuildInfo(root).commit).toBeNull();
 });
 it("健康接口只公开构建元数据，缺失身份时标明 unknown",async()=>{
  vi.stubEnv("CRASHROOM_BUILD_INFO","");vi.stubEnv("SIM_SIGNING_SECRET","synthetic-signing-key-32-characters-long");
  expect((await(await GET()).json()).build.mode).toBe("unknown");
  const info=createBuildInfo(fixture());vi.stubEnv("CRASHROOM_BUILD_INFO",JSON.stringify(info));
  vi.stubEnv("LLM_API_KEY","synthetic-private-value-never-exposed");const response=await GET(),body=await response.text();
  expect(JSON.parse(body).build).toEqual(info);expect(response.headers.get("cache-control")).toBe("no-store");expect(body).not.toContain("synthetic-private-value");
 });
});
