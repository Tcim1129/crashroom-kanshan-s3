import { z } from "zod";
const schema=z.strictObject({version:z.string().max(40),commit:z.string().regex(/^[0-9a-f]{40,64}$/u).nullable(),dirty:z.boolean().nullable(),sourceSha256:z.string().regex(/^[0-9a-f]{64}$/u),buildId:z.string().regex(/^crashroom-[0-9a-f]{20}$/u),builtAt:z.iso.datetime(),mode:z.enum(["production","development"])});
export function getBuildInfo(){
  try{return schema.parse(JSON.parse(process.env.CRASHROOM_BUILD_INFO??""));}
  catch{return{version:"unknown",commit:null,dirty:null,sourceSha256:null,buildId:null,builtAt:null,mode:"unknown" as const};}
}
