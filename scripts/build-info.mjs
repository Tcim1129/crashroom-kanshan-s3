import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// Fingerprint the actual runtime/test/build inputs, including untracked source.
// Credentials, generated output and evidence logs are deliberately not inputs.
export function sourceFingerprint(root) {
  const files=[];
  function walk(relative) {
    const absolute=path.join(root,relative);if(!existsSync(absolute))return;
    for(const entry of readdirSync(absolute,{withFileTypes:true})) {
      if(entry.isSymbolicLink())throw new Error("Source inputs must not contain symlinks");
      const child=path.posix.join(relative,entry.name);
      if(entry.isDirectory())walk(child);else if(entry.isFile())files.push(child);
    }
  }
  for(const directory of ["src","public","scripts","tests"])walk(directory);
  for(const filename of ["package.json","package-lock.json","next.config.ts","tsconfig.json","vitest.config.ts","postcss.config.mjs",".env.example"])if(existsSync(path.join(root,filename)))files.push(filename);
  const hash=createHash("sha256");
  for(const filename of files.sort()){hash.update(filename);hash.update("\0");hash.update(readFileSync(path.join(root,filename)));hash.update("\0");}
  return hash.digest("hex");
}
export function createBuildInfo(root=process.cwd(),mode="production") {
  const sourceSha256=sourceFingerprint(root);let commit=null,dirty=null;
  try {
    const top=execFileSync("git",["rev-parse","--show-toplevel"],{cwd:root,encoding:"utf8",stdio:["ignore","pipe","ignore"],windowsHide:true}).trim();
    if(path.resolve(top)!==path.resolve(root))throw new Error("Archive nested inside another checkout");
    commit=execFileSync("git",["rev-parse","HEAD"],{cwd:root,encoding:"utf8",windowsHide:true}).trim();
    dirty=Boolean(execFileSync("git",["status","--porcelain","--untracked-files=normal"],{cwd:root,encoding:"utf8",windowsHide:true}).trim());
  }catch{
    // An exported snapshot can preserve its base commit, but only if its source
    // fingerprint still matches. Never call an uncommitted snapshot a clean commit.
    try{const manifest=JSON.parse(readFileSync(path.join(root,"release-source.json"),"utf8"));if(manifest.sourceSha256===sourceSha256){commit=manifest.commit;dirty=manifest.dirty;}}catch{}
  }
  return {version:JSON.parse(readFileSync(path.join(root,"package.json"),"utf8")).version,commit,dirty,sourceSha256,buildId:`crashroom-${sourceSha256.slice(0,20)}`,builtAt:new Date().toISOString(),mode};
}
export function saveBuildInfo(root,info){const folder=path.join(root,".crashroom");mkdirSync(folder,{recursive:true});writeFileSync(path.join(folder,"build-info.json"),JSON.stringify(info,null,2));}
