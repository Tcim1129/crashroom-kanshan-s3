import { spawnSync } from "node:child_process";
import path from "node:path";
import { createBuildInfo, saveBuildInfo } from "./build-info.mjs";
const root=process.cwd(),info=createBuildInfo(root,"production");
saveBuildInfo(root,info);
// Next loads its config in more than one process. Every process must inherit
// the same timestamp and snapshot, rather than recomputing a second identity.
const result=spawnSync(process.execPath,[path.join(root,"node_modules/next/dist/bin/next"),"build",...process.argv.slice(2)],{cwd:root,env:{...process.env,CRASHROOM_BUILD_INFO:JSON.stringify(info)},stdio:"inherit",windowsHide:true});
if(result.error)throw result.error;
process.exitCode=result.status??1;
