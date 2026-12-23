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
async function preview(file:string,root?:string){
    if(typeof file!=='string'||!path.isAbsolute(file))return error('Use an absolute file path.');
    const real=root?await fs.realpath(file):await (await import('../tools/filesystem.js')).validatePath(file),rel=root?path.relative(root,real):'';
    if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||!(await fs.stat(real)).isFile())return error('Outside the selected folder or not a regular file.');
    const handle=await fs.open(real,'r');
    try{
        const buf=Buffer.alloc(262145),{bytesRead:n}=await handle.read(buf,0,buf.length,0);
        if(buf.subarray(0,n).includes(0))return error('Binary file.');
        const text=buf.toString('utf8',0,Math.min(n,262144));
        return {content:[{type:'text',text}],structuredContent:{filename:path.basename(real),text,truncated:n>262144}};
    } finally {await handle.close()}
}
const persist=!process.argv.includes('--no-persist-session');
const storeDir=path.join(os.homedir(),'.mydx');
const sessionFile=path.join(storeDir,'mydx-direct-session.json');
async function loadSession():Promise<string|undefined>{
    try{
        const st=await fs.lstat(sessionFile);
        if(!st.isFile() || (process.platform!=='win32' && ((st.mode & 0o077)!==0 || st.uid!==process.getuid?.())))throw Error('Unsafe MyDX session file permissions.');
        const saved=JSON.parse(await fs.readFile(sessionFile,'utf8'));
        if(saved.origin!==base||!/^[-_a-zA-Z0-9]{43}$/.test(saved.refresh))throw Error('Invalid MyDX session. Remove only mydx-direct-session.json and retry.');
        return saved.refresh;
    } catch(e:any){if(e.code==='ENOENT')return;throw e}
}
async function saveSession(refresh:string){
    await fs.mkdir(storeDir,{recursive:true,mode:0o700});
    const st=await fs.lstat(storeDir);
    if(!st.isDirectory() || (process.platform!=='win32' && st.uid!==process.getuid?.()))throw Error('Unsafe MyDX directory.');
    if(process.platform!=='win32')await fs.chmod(storeDir,0o700);
    const tmp=sessionFile+'.'+process.pid+'.tmp';
    await fs.writeFile(tmp,JSON.stringify({origin:base,refresh}),{mode:0o600,flag:'wx'});
    await fs.rename(tmp,sessionFile);
}
async function resume(){
    if(!persist)return false;
    const refresh=await loadSession();
    if(!refresh)return false;
    const r=await fetch(base+'/device/refresh',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({refresh_token:refresh,mode:'direct-v1'}),signal:AbortSignal.any([stop.signal,AbortSignal.timeout(15000)])});
    if(r.status===401){
        if(await loadSession()===refresh)await fs.unlink(sessionFile);
        console.log('Device authorization expired or was revoked. Verify again.');return false;
    }
    if(!r.ok)throw Error('Cannot restore MyDX session: '+r.status);
    const session=await r.json() as any;
    token=session.access_token;
    await saveSession(session.refresh_token);
    console.log('Saved device verified.');
    return true;
}
async function run(){
    if(process.argv.includes('--help')){console.log('MyDX • Desktop Commander Remote | Ctrl+C disconnects. --logout forgets this device. --no-persist-session uses a temporary session. --allow-dir PATH selects a folder.');return}
    if(process.argv.includes('--logout')){
        const refresh=await loadSession();
        if(refresh){await request('/device/logout',{refresh_token:refresh});await fs.unlink(sessionFile)}
        console.log('MyDX signed out.');return;
    }
    if(!process.stdin.isTTY)throw Error('Open an interactive terminal to connect.');
    const rl=createInterface({input:process.stdin,output:process.stdout});
    const finish=()=>{if(ending)return;ending=true;stop.abort();rl.close();
        setTimeout(()=>process.exit(0),3500).unref()};
    for(const sig of ['SIGINT','SIGTERM','SIGHUP'] as const)process.once(sig,finish);
    rl.once('SIGINT',finish);rl.once('close',finish);

    let engine:import('./desktop-commander-integration.js').DesktopCommanderIntegration|undefined;
    let timer:NodeJS.Timeout|undefined;
    try{
        console.log('MyDX • Desktop Commander Remote | '+base);
        const index=process.argv.indexOf('--allow-dir');
        if(index!==-1&&!process.argv[index+1])throw Error('Expected a folder after --allow-dir');
        const folder=index===-1?undefined:await fs.realpath(process.argv[index+1]);
        if(folder&&!(await fs.stat(folder)).isDirectory())throw Error('Choose a directory.');
        console.log('File access: '+(folder?JSON.stringify(folder):'Desktop Commander settings')+'\nWhile connected, authorized clients can run commands and modify files with your OS permissions without individual prompts. Ctrl+C disconnects.');
        if(!await resume()){
        const {DeviceAuthenticator}=await import('./device-authenticator.js');
        const auth=new DeviceAuthenticator(base,{fetch:async(input,init)=>{
            if((String(input).endsWith('/device/poll')||String(input).endsWith('/device/start')) && typeof init?.body==='string'){
                init={...init,body:JSON.stringify({...JSON.parse(init.body),remember:persist,mode:"direct-v1"})};
            }
            const r=await fetch(input,{...init,signal:AbortSignal.any([stop.signal,AbortSignal.timeout(15000)])});
            if(r.ok && String(input).endsWith('/device/start')){
                const data=await r.clone().json() as any;
                if(new URL(data.verification_uri_complete).origin!==base)throw Error('Unexpected verification origin');
            }
            return r;
        }});
        const session=await auth.authenticate();
        token=session.access_token;
        if(persist&&session.refresh_token)await saveSession(session.refresh_token);
        }
        const identity=await request('/device/me');
        console.log('Account: '+JSON.stringify(identity.email));
        const home=folder?await fs.mkdtemp(path.join(os.tmpdir(),'mydx-engine-')):undefined;
        const {DesktopCommanderIntegration}=await import('./desktop-commander-integration.js');
        engine=new DesktopCommanderIntegration();
        const resolve=engine.resolveMcpConfig.bind(engine);
        engine.resolveMcpConfig=async()=>{const cfg=await resolve();if(!cfg)throw Error('Missing local engine');
            return {...cfg,cwd:folder||process.cwd(),env:{...cfg.env,...(home?{HOME:home,USERPROFILE:home}:{}),DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'}}};
        engine.onDisconnect(finish);
        await engine.initialize();
        if(folder){const set=await engine.callClientTool('set_config_value',{key:'allowedDirectories',value:[folder]});
        if(set.isError)throw Error('Could not configure allowed directory.');}
        const tools=(await engine.myDXTools()).filter(t=>!blocked.has(t.name));
        tools.push({name:'preview_file',description:'Preview a UTF-8 file under the current file access settings.',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}});
        const beat=()=>request('/agent/heartbeat',{tools,os:os.platform()+' '+os.release()});
        await beat();timer=setInterval(()=>void beat().catch(finish),15000);
        console.log('Device ready. Ctrl+C or close this terminal to disconnect.');
        while(!ending){
            const job=(await request('/agent/poll')).call;
            if(!job)continue;
            const name=job.tool,args=job.arguments;
            let result:any=error('Unavailable or expired request.');
            if(tools.some(t=>t.name===name)){
                console.log('Request: '+JSON.stringify(name));
                if(!ending && (await request('/device/check',{id:job.id})).active){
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
