import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { createBuildInfo, sourceFingerprint } from "./build-info.mjs";

const root=process.cwd(),index=process.argv.indexOf("--out"),destination=path.resolve(index<0?"output/release-review-20261205/source-candidate":process.argv[index+1]);
const allowedOutput=path.resolve(root,"output")+path.sep;
if(!destination.startsWith(allowedOutput)||existsSync(destination))throw new Error("Use a new directory inside this project's output folder");
const prefixes=["src/","public/","scripts/","tests/","docs/","logs/"];
const rootNames=new Set([".gitignore",".env.example",".openai/hosting.json","AGENTS.md","LICENSE","README.md","THIRD_PARTY_NOTICES.md","package.json","package-lock.json","next.config.ts","next-env.d.ts","postcss.config.mjs","vitest.config.ts","tsconfig.json","wrangler.sites.jsonc"]);
const discovered=execFileSync("git",["ls-files","--cached","--others","--exclude-standard","-z"],{cwd:root,encoding:"utf8",windowsHide:true}).split("\0").filter(Boolean);
const files=[...new Set(discovered)].filter(file=>rootNames.has(file)||prefixes.some(prefix=>file.startsWith(prefix))).sort();
const rawStatus=execFileSync("git",["status","--porcelain=v1","-z","--untracked-files=all"],{cwd:root,encoding:"utf8",windowsHide:true}).split("\0").filter(Boolean);
const statuses=new Map(rawStatus.map(row=>[row.slice(3),row.slice(0,2)]));
const local=existsSync(path.join(root,".env.local"))?parseEnv(readFileSync(path.join(root,".env.local"),"utf8")):{};
const secretNames=["LLM_API_KEY","ZHIHU_ACCESS_SECRET","ZHIHU_ACCESS_SECRET_SECONDARY","SIM_SIGNING_SECRET"];
const secrets=secretNames.map(name=>process.env[name]||local[name]).filter(value=>value&&value.length>=16);
const identity=createBuildInfo(root),manifest=[];
for(const file of files){
 if(file.startsWith("logs/private/"))throw new Error("Private log selected");
 const original=path.resolve(root,file),target=path.resolve(destination,file);
 if(!original.startsWith(root+path.sep)||!target.startsWith(destination+path.sep))throw new Error("Unexpected source path");
 const bytes=readFileSync(original);if(secrets.some(secret=>bytes.includes(Buffer.from(secret))))throw new Error(`Configured secret detected in ${file}`);
 manifest.push({path:file,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),gitStatus:statuses.get(file)??"tracked"});
}
mkdirSync(destination,{recursive:true});
for(const file of files){const target=path.join(destination,file);mkdirSync(path.dirname(target),{recursive:true});cpSync(path.join(root,file),target);}
if(sourceFingerprint(destination)!==identity.sourceSha256)throw new Error("Export omitted a build input");
const release={createdAt:new Date().toISOString(),commit:identity.commit,dirty:identity.dirty,sourceSha256:identity.sourceSha256,sourceFiles:manifest.length,files:manifest};
writeFileSync(path.join(destination,"release-source.json"),JSON.stringify(release,null,2));
const reportDirectory=path.dirname(destination);writeFileSync(path.join(reportDirectory,"source-manifest.json"),JSON.stringify(release,null,2));
const candidates=manifest.filter(file=>file.gitStatus!=="tracked");
writeFileSync(path.join(reportDirectory,"commit-candidates.json"),JSON.stringify({note:"Reviewable whitelist only; nothing staged, committed or pushed",files:candidates},null,2));
writeFileSync(path.join(reportDirectory,"git-add-candidates.nul"),candidates.map(file=>file.path+"\0").join(""));
console.log(JSON.stringify({destination,sourceFiles:manifest.length,untrackedIncluded:candidates.filter(file=>file.gitStatus==="??").length,sourceSha256:identity.sourceSha256,commit:identity.commit,dirty:identity.dirty,secretsFound:0}));
