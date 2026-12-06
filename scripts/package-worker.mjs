import { readFile, readdir, stat, writeFile, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { parseEnv } from 'node:util';
const root=process.cwd(), server=path.join(root,'dist/server');
const buildInfo=JSON.parse(await readFile(path.join(root,'.crashroom/build-info.json'),'utf8'));
const mime={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8','.html':'text/html; charset=utf-8'};
let localEnv={};try{localEnv=parseEnv(await readFile(path.join(root,'.env.local'),'utf8'));}catch{}
const secrets=[...new Set(['ZHIHU_ACCESS_SECRET','ZHIHU_ACCESS_SECRET_SECONDARY','SIM_SIGNING_SECRET','LLM_API_KEY'].map(key=>process.env[key]||localEnv[key]).filter(Boolean))];
function scan(bytes,name){if(secrets.some(value=>bytes.includes(Buffer.from(value))))throw new Error(`Secret detected in generated artifact: ${name}`);}
const assets={};
async function add(filename,key){const bytes=await readFile(filename);scan(bytes,key);assets[key]={data:bytes.toString('base64'),type:mime[path.extname(filename)]||'application/octet-stream'};}
async function walk(directory,prefix){for(const entry of await readdir(directory,{withFileTypes:true})){if(entry.isSymbolicLink())throw new Error('Assets must not contain symlinks.');const filename=path.join(directory,entry.name),key=prefix+'/'+entry.name;if(entry.isDirectory())await walk(filename,key);else await add(filename,key);}}
await walk(path.join(root,'.next/static'),'/_next/static');await walk(path.join(root,'public'),'');
await add(path.join(root,'.next/server/app/index.html'),'/');
await add(path.join(root,'.next/server/app/_not-found.html'),'/404.html');
await mkdir(server,{recursive:true});
const source=`
import {GET as health} from './src/app/api/health/route.ts';
import {POST as intake} from './src/app/api/sim/intake/route.ts';
import {POST as start} from './src/app/api/sim/start/route.ts';
import {POST as confirm} from './src/app/api/sim/confirm/route.ts';
import {POST as step} from './src/app/api/sim/step/route.ts';
import {POST as reload} from './src/app/api/sim/reload/route.ts';
import {POST as plan} from './src/app/api/sim/plan/route.ts';
const assets=${JSON.stringify(assets)}, decoded=new Map();
const routes={'/api/health':{GET:health},'/api/sim/intake':{POST:intake},'/api/sim/start':{POST:start},'/api/sim/confirm':{POST:confirm},'/api/sim/step':{POST:step},'/api/sim/reload':{POST:reload},'/api/sim/plan':{POST:plan}};
export default {async fetch(request,env){
 for(const key of ['SIM_SIGNING_SECRET','ZHIHU_ACCESS_SECRET','ZHIHU_ACCESS_SECRET_SECONDARY','ZHIHU_API_PROFILE','ZHIHU_TIMEOUT_MS','LLM_BASE_URL','LLM_API_KEY','LLM_MODEL']){if(typeof env[key]==='string')process.env[key]=env[key];else delete process.env[key];}
 const url=new URL(request.url), route=routes[url.pathname];
 if(route){const handler=route[request.method];return handler?handler(request):new Response('Method not allowed',{status:405,headers:{Allow:Object.keys(route).join(', '),'Cache-Control':'no-store'}});}
 if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method not allowed',{status:405});
 const key=assets[url.pathname]?url.pathname:'/404.html',value=assets[key];
 if(!decoded.has(key))decoded.set(key,Uint8Array.from(atob(value.data),char=>char.charCodeAt(0)));
 return new Response(request.method==='HEAD'?null:decoded.get(key),{status:key==='/404.html'?404:200,headers:{'Content-Type':value.type,'Cache-Control':key.startsWith('/_next/static/')?'public,max-age=31536000,immutable':key==='/'?'no-cache':'public,max-age=3600','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY'}});
}};`;
await build({stdin:{contents:source,resolveDir:root,sourcefile:'sites-entry.ts'},outfile:path.join(server,'index.js'),bundle:true,format:'esm',platform:'neutral',target:'es2022',conditions:['workerd','worker','browser'],external:['node:*'],define:{'process.env.NODE_ENV':'"production"','process.env.CRASHROOM_BUILD_INFO':JSON.stringify(JSON.stringify(buildInfo))},minify:true,legalComments:'eof'});
scan(await readFile(path.join(server,'index.js')),'Sites Worker');
await mkdir(path.join(root,'dist/.openai'),{recursive:true});await writeFile(path.join(root,'dist/.openai/hosting.json'),await readFile(path.join(root,'.openai/hosting.json')));
for(const name of ['worker.js','worker.js.map','README.md']){try{await unlink(path.join(server,name));}catch(error){if(error.code!=='ENOENT')throw error;}}
console.log(JSON.stringify({output:'dist/server/index.js',bytes:(await stat(path.join(server,'index.js'))).size,embeddedAssets:Object.keys(assets).length,configuredSecretsScanned:secrets.length,secretMatches:0,routing:'Next prerender + original App Router handlers'}));
