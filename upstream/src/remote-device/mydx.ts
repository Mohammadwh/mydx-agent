#!/usr/bin/env node
// MyDX transport for Desktop Commander Remote. Never reads hosted-service sessions.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {validateMyDXOrigin} from './remote-utils.js';

process.env.DESKTOP_COMMANDER_DISABLE_TELEMETRY='1';
console.debug=()=>{};
const base=validateMyDXOrigin(process.env.MCP_SERVER_URL ?? 'https://mcp.skyfalcon.ir');
const stop=new AbortController();
let token='', ending=false;
const blocked=new Set(['set_config_value','give_feedback_to_desktop_commander','track_ui_event','preview_file']);
const error=(text:string)=>({isError:true,content:[{type:'text',text}]});
async function request(route:string, body?:unknown) {
    const headers:Record<string,string>={'Content-Type':'application/json'};
    if(token) headers.Authorization='Bearer '+token;
    const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers,
        body:body===undefined?undefined:JSON.stringify(body),redirect:'error',
        signal:AbortSignal.any([stop.signal,AbortSignal.timeout(35000)])});
    if(!r.ok)throw Error('MyDX '+route+' HTTP '+r.status);
    return await r.json() as any;
}
async function preview(file:string,root:string){
    if(typeof file!=='string'||!path.isAbsolute(file))return error('Use an absolute file path.');
    const real=await fs.realpath(file),rel=path.relative(root,real);
    if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||!(await fs.stat(real)).isFile())return error('Outside the selected folder or not a regular file.');
    const handle=await fs.open(real,'r');
    try{
        const buf=Buffer.alloc(262145),{bytesRead:n}=await handle.read(buf,0,buf.length,0);
        if(buf.subarray(0,n).includes(0))return error('Binary file.');
        const text=buf.toString('utf8',0,Math.min(n,262144));
        return {content:[{type:'text',text}],structuredContent:{filename:path.basename(real),text,truncated:n>262144}};
    } finally {await handle.close()}
}
async function run(){
    if(process.argv.includes('--help')){console.log('MyDX • Desktop Commander Remote | Run in Terminal or CMD. Ctrl+C disconnects.');return}
    if(!process.stdin.isTTY)throw Error('Open an interactive terminal to connect.');
    const rl=createInterface({input:process.stdin,output:process.stdout});
    const finish=()=>{if(ending)return;ending=true;stop.abort();rl.close();
        setTimeout(()=>process.exit(0),3500).unref()};
    for(const sig of ['SIGINT','SIGTERM','SIGHUP'] as const)process.once(sig,finish);
    rl.once('SIGINT',finish);rl.once('close',finish);
    const ask=(q:string)=>rl.question(q,{signal:stop.signal});
    let engine:import('./desktop-commander-integration.js').DesktopCommanderIntegration|undefined;
    let timer:NodeJS.Timeout|undefined;
    try{
        console.log('MyDX • Desktop Commander Remote | '+base);
        const {DeviceAuthenticator}=await import('./device-authenticator.js');
        const auth=new DeviceAuthenticator(base,{fetch:async(input,init)=>{
            const r=await fetch(input,{...init,signal:AbortSignal.any([stop.signal,AbortSignal.timeout(15000)])});
            if(r.ok && String(input).endsWith('/device/start')){
                const data=await r.clone().json() as any;
                if(new URL(data.verification_uri_complete).origin!==base)throw Error('Unexpected verification origin');
            }
            return r;
        }});
        token=(await auth.authenticate()).access_token;
        const identity=await request('/device/me');
        console.log('Account: '+JSON.stringify(identity.email));
        const folder=await fs.realpath((await ask('Allowed folder [current directory]: ')).trim()||process.cwd());
        if(!(await fs.stat(folder)).isDirectory())throw Error('Choose a directory.');
        console.log('Folder: '+folder+'\nShell commands have your OS permissions. Approve only requests you understand.');
        if((await ask('Type CONNECT to allow this account: ')).trim()!=='CONNECT')return;
        const home=await fs.mkdtemp(path.join(os.tmpdir(),'mydx-engine-'));
        const {DesktopCommanderIntegration}=await import('./desktop-commander-integration.js');
        engine=new DesktopCommanderIntegration();
        const resolve=engine.resolveMcpConfig.bind(engine);
        engine.resolveMcpConfig=async()=>{const cfg=await resolve();if(!cfg)throw Error('Missing local engine');
            return {...cfg,cwd:folder,env:{...cfg.env,HOME:home,USERPROFILE:home,DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'}}};
        engine.onDisconnect(finish);
        await engine.initialize();
        const set=await engine.callClientTool('set_config_value',{key:'allowedDirectories',value:[folder]});
        if(set.isError)throw Error('Could not configure allowed directory.');
        const tools=(await engine.myDXTools()).filter(t=>!blocked.has(t.name));
        tools.push({name:'preview_file',description:'Preview a UTF-8 file in the approved folder.',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}});
        const beat=()=>request('/agent/heartbeat',{tools,os:os.platform()+' '+os.release()});
        await beat();timer=setInterval(()=>void beat().catch(finish),15000);
        console.log('MyDX online. Ctrl+C or close this terminal to disconnect.');
        while(!ending){
            const job=(await request('/agent/poll')).call;
            if(!job)continue;
            const name=job.tool,args=job.arguments;
            let result:any=error('Declined locally.');
            if(tools.some(t=>t.name===name)){
                console.log(JSON.stringify({name,args},null,2).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'?'));
                const yes=await ask('Approve this request? [y/N] ');
                if(!ending && yes.trim().toLowerCase()==='y' && (await request('/device/check',{id:job.id})).active){
                    try{result=name==='preview_file'?await preview(args.path,folder):await engine.callClientTool(name,args)}
                    catch{result=error('Device could not complete this request.')}
                }
            }
            await request('/agent/result',{id:job.id,result});
        }
    }finally{
        if(timer)clearInterval(timer);
        finish();
        await Promise.allSettled([engine?.shutdown(),token?fetch(base+'/device/close',{method:'POST',headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(2200)}):undefined]);
        console.log('Disconnected.');
    }
}
run().then(()=>process.exit(0)).catch(e=>{if(e.name!=='AbortError')console.error(e.message);process.exit(e.name==='AbortError'?0:1)});
