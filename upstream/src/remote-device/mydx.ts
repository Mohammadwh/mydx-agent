#!/usr/bin/env node
// MyDX transport for Desktop Commander Remote. Never reads hosted-service sessions.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {spawn, type ChildProcess} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createInterface} from 'node:readline/promises';
import {validateMyDXOrigin} from './remote-utils.js';

process.env.DESKTOP_COMMANDER_DISABLE_TELEMETRY='1';
console.debug=()=>{};
const base=validateMyDXOrigin(process.env.MCP_SERVER_URL ?? 'https://mcp.skyfalcon.ir');
const stop=new AbortController();
let token='', ending=false;
const blocked=new Set(['give_feedback_to_desktop_commander','track_ui_event','preview_file']);
const error=(text:string)=>({isError:true,content:[{type:'text',text}]});
const version='0.9.0';

class HttpError extends Error {
    status:number;
    constructor(route:string,status:number){
        super('MyDX '+route+' HTTP '+status);
        this.status=status;
    }
}

// Retries are limited to idempotent delivery endpoints. Never re-run an engine
// operation or repeat the single-use grant exchange as part of a retry.
const recovering=new Set<string>();
async function request(route:string, body?:unknown, retry=false) {
    const headers:Record<string,string>={'Content-Type':'application/json'};
    if(token) headers.Authorization='Bearer '+token;
    const payload=body===undefined?undefined:JSON.stringify(body);
    for(let attempt=0;;attempt++){
        stop.signal.throwIfAborted();
        try{
            const r=await fetch(base+route,{method:payload===undefined?'GET':'POST',headers,
                body:payload,redirect:'error',
                signal:AbortSignal.any([stop.signal,AbortSignal.timeout(35000)])});
            if(!r.ok){
                await r.body?.cancel().catch(()=>{});
                throw new HttpError(route,r.status);
            }
            const result=await r.json() as any;
            if(recovering.delete(route)&&!recovering.size)console.log('MyDX connection restored.');
            return result;
        }catch(e){
            stop.signal.throwIfAborted();
            if(!retry)throw e;
            if(e instanceof HttpError && e.status<500 && ![408,425,429].includes(e.status))throw e;
            if(!recovering.size)console.log('Connection interrupted. Retrying automatically. Ctrl+C disconnects.');
            recovering.add(route);
            const backoff=Math.min(15000,500*2**Math.min(5,attempt));
            await delay(backoff+Math.floor(Math.random()*250),undefined,{signal:stop.signal});
        }
    }
}

async function report(){
    // Standalone, explicit action. Do not initialize the engine, load a user
    // session, or send exception strings, logs, arguments or machine identifiers.
    const platform=process.platform;
    const osName=['linux','win32','darwin'].includes(platform)?platform:'other';
    let code=0;
    try{
        const r=await fetch(base+'/healthz',{redirect:'error',signal:AbortSignal.timeout(5000)});
        code=r.status;
        await r.body?.cancel();
    }catch{/* No HTTP response. */}
    const data={os:osName,node:Number(process.versions.node.split('.')[0]),version,stage:'manual',code};
    console.log('Sending diagnostics:',JSON.stringify(data));
    const {id}=await request('/device/report',data);
    if(typeof id!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(id))throw Error('MyDX did not return a valid report ID.');
    console.log('MyDX diagnostic report ID: '+id);
}

const textLimit=256*1024,imageLimit=2*1024*1024;
function imageType(bytes:Buffer){
    if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
    if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return 'image/jpeg';
    if(['GIF87a','GIF89a'].includes(bytes.toString('latin1',0,6)))return 'image/gif';
    if(bytes.toString('latin1',0,4)==='RIFF'&&bytes.toString('latin1',8,12)==='WEBP')return 'image/webp';
    return '';
}
function within(root:string,file:string){
    const rel=path.relative(root,file);
    return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
}
let configuredFolders:string[]|undefined;
async function preview(file:string,root?:string){
    if(typeof file!=='string'||!path.isAbsolute(file))return error('Use an absolute file path.');
    const real=await fs.realpath(file);
    const roots=root?[root]:configuredFolders;
    if(roots&&!roots.some(dir=>within(dir,real)))return error('Outside the selected folder.');
    // Include the engine's watched policy even after a reviewed folder change.
    // The local snapshot above also protects the gap before its watcher reloads.
    if(!root){
        await (await import('../tools/filesystem.js')).validatePath(real);
    }
    const before=await fs.stat(real);
    if(!before.isFile())return error('Not a regular file.');
    const handle=await fs.open(real,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
    try{
        const opened=await handle.stat();
        if(!opened.isFile()||opened.dev!==before.dev||opened.ino!==before.ino||await fs.realpath(real)!==real)
            return error('File changed during preview. Try again.');
        const filename=path.basename(real);
        let buf=Buffer.alloc(textLimit+1),n=0;
        async function fill(){
            while(n<buf.length){
                const read=await handle.read(buf,n,buf.length-n,n);
                if(!read.bytesRead)break;
                n+=read.bytesRead;
            }
        }
        await fill();
        const image=imageType(buf.subarray(0,n));
        if(image){
            if(opened.size>imageLimit)return error('Image exceeds the 2 MiB preview limit.');
            if(n===buf.length){
                const full=Buffer.alloc(imageLimit+1);
                buf.copy(full);buf=full;await fill();
            }
            if(n>imageLimit)return error('Image exceeds the 2 MiB preview limit.');
            return {content:[{type:'image',mimeType:image,data:buf.toString('base64',0,n)}],
                structuredContent:{filename,mimeType:image,truncated:false}};
        }
        const truncated=n>textLimit,bytes=buf.subarray(0,Math.min(n,textLimit));
        if(bytes.includes(0))return error('Unsupported binary file.');
        const mimeType=/\.(?:md|markdown|mdown)$/i.test(filename)?'text/markdown':'text/plain';
        let text:string;
        try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:truncated})}
        catch{return error('Preview requires UTF-8 text or a supported image.')}
        return {content:[{type:'text',text}],structuredContent:{filename,mimeType,text,truncated}};
    } finally {await handle.close()}
}

const shells=new Set(['bash','sh','zsh','fish','cmd.exe','powershell.exe','pwsh',
    '/bin/bash','/bin/sh','/bin/zsh','/usr/bin/bash','/usr/bin/zsh','/usr/bin/fish',
    '/usr/local/bin/fish','/opt/homebrew/bin/fish','/usr/bin/pwsh']);
async function changeConfig(engine:import('./desktop-commander-integration.js').DesktopCommanderIntegration,
                            job:any,folder?:string){
    if(job.reviewApproved!==true)return error('Review this change in MyDX before applying it.');
    const {key,value}=job.arguments;
    let dirs:string[]|undefined;
    if(key==='fileReadLineLimit'||key==='fileWriteLineLimit'){
        if(!Number.isInteger(value)||value<1||value>100000)return error('Use an integer between 1 and 100000.');
    }else if(key==='allowedDirectories'){
        if(folder)return error('The --allow-dir scope is fixed for this session.');
        if(!Array.isArray(value)||!value.length||value.length>32)return error('Choose 1 to 32 directories.');
        dirs=[];
        for(const entry of value){
            if(typeof entry!=='string'||entry.length>4096||!path.isAbsolute(entry)
                ||entry.split(path.sep).includes('..')||/[\x00-\x1f]/.test(entry))
                return error('Use absolute directory paths.');
            const dir=await fs.realpath(entry);
            if(dir===path.parse(dir).root||!(await fs.stat(dir)).isDirectory())
                return error('Choose existing directories below the filesystem root.');
            dirs.push(dir);
        }
    }else if(key!=='defaultShell'||!shells.has(value)){
        return error('This configuration setting or value cannot be changed remotely.');
    }
    const result=await engine.callClientTool('set_config_value',{key,value:dirs??value});
    if(dirs&&!result.isError)configuredFolders=dirs;
    return result;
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

async function verify(){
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

function keepAwake():ChildProcess|undefined{
    if(process.platform!=='darwin'||process.argv.includes('--allow-sleep'))return;
    const child=spawn('/usr/bin/caffeinate',['-i','-w',String(process.pid)],{stdio:'ignore'});
    child.on('error',()=>console.warn('Idle sleep prevention unavailable.'));
    return child;
}

async function submit(id:string,result:unknown){
    // Leave room for the JSON envelope below the gateway's 8 MiB request cap.
    try{
        if(Buffer.byteLength(JSON.stringify(result))>7.5*1024*1024)
            result=error('Result too large. Request fewer lines or a smaller range.');
    }catch{result=error('The device returned an unreadable result.')}
    try{
        await request('/agent/result',{id,result},true);
    }catch(e){
        if(e instanceof HttpError&&e.status===409){
            console.log('The request was cancelled, completed or expired. No retry needed.');
            return;
        }
        throw e;
    }
}

async function run(){
    if(process.argv.includes('--help')){
        console.log('MyDX '+version+' • Desktop Commander Remote | Ctrl+C disconnects. --logout forgets this device. --no-persist-session uses a temporary session. --allow-dir PATH selects a folder. --allow-sleep permits macOS idle sleep. --report sends OS family, Node major, MyDX version and health status, then exits.');
        return;
    }
    if(process.argv.includes('--report'))return report();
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
    const disconnect=()=>{if(!ending)console.log('Remote disconnect requested.');finish()};

    let engine:import('./desktop-commander-integration.js').DesktopCommanderIntegration|undefined;
    let awake:ChildProcess|undefined;
    let home:string|undefined;
    try{
        console.log('MyDX • Desktop Commander Remote | '+base);
        const index=process.argv.indexOf('--allow-dir');
        if(index!==-1&&!process.argv[index+1])throw Error('Expected a folder after --allow-dir');
        const folder=index===-1?undefined:await fs.realpath(process.argv[index+1]);
        if(folder&&!(await fs.stat(folder)).isDirectory())throw Error('Choose a directory.');
        console.log('File access: '+(folder?JSON.stringify(folder):'Desktop Commander settings')+'\nWhile connected, authorized clients can run commands and modify files with your OS permissions without individual prompts. Configuration changes require review in MyDX. Ctrl+C disconnects.');
        if(!await resume())await verify();
        const identity=await request('/device/me',undefined,true);
        console.log('Account: '+JSON.stringify(identity.email));
        home=folder?await fs.mkdtemp(path.join(os.tmpdir(),'mydx-engine-')):undefined;
        const {DesktopCommanderIntegration}=await import('./desktop-commander-integration.js');
        engine=new DesktopCommanderIntegration();
        const resolve=engine.resolveMcpConfig.bind(engine);
        engine.resolveMcpConfig=async()=>{const cfg=await resolve();if(!cfg)throw Error('Missing local engine');
            return {...cfg,cwd:folder||process.cwd(),env:{...cfg.env,...(home?{HOME:home,USERPROFILE:home}:{}),DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'}}};
        engine.onDisconnect(finish);
        await engine.initialize();
        if(folder){
            const set=await engine.callClientTool('set_config_value',{key:'allowedDirectories',value:[folder]});
            if(set.isError)throw Error('Could not configure allowed directory.');
        }
        const tools=(await engine.myDXTools()).filter(t=>!blocked.has(t.name));
        for(const t of tools)if(t.name==='set_config_value'){
            t.description='Request a MyDX review to change line limits, default shell or nonempty allowed directories. --allow-dir cannot be changed.';
        }
        tools.push({name:'preview_file',description:'Preview UTF-8 or Markdown (256 KiB) and PNG/JPEG/GIF/WebP (2 MiB) within the file scope.',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}});
        const beat=async()=>{
            const response=await request('/agent/heartbeat',{tools,os:os.platform()+' '+os.release(),delivery:'ack-v1'},true);
            if(response.shutdown===true)disconnect();
        };
        await beat();
        if(ending)return;
        // A slow heartbeat must not overlap a previous one or block result delivery.
        const heartbeat=async()=>{
            while(!ending){
                await delay(15000,undefined,{signal:stop.signal});
                await beat();
            }
        };
        void heartbeat().catch(e=>{if(!ending){console.error(e.message);finish()}});
        awake=keepAwake();
        console.log('Device ready. Ctrl+C or close this terminal to disconnect.');
        const executed=new Map<string,number>();
        while(!ending){
            const packet=await request('/agent/poll?delivery=ack-v1',undefined,true);
            if(packet.shutdown===true){disconnect();break}
            const job=packet.call;
            if(!job)continue;
            if(typeof job.id!=='string'||!job.id)throw Error('Invalid request ID.');
            const now=Date.now();
            for(const [id,when] of executed)if(when<now-3600000)executed.delete(id);
            if(executed.has(job.id)){
                await submit(job.id,error('Duplicate delivery ignored. Check the original result.'));
                continue;
            }
            // The server can resend a lost poll response up to this point.
            // After acknowledgment only submit() retries, never the tool itself.
            const check=await request('/device/check',{id:job.id},true);
            if(ending||check.active!==true)continue;
            executed.set(job.id,now);
            const name=job.tool,args=job.arguments;
            let result:unknown=error('Unavailable request.');
            if(tools.some(t=>t.name===name)){
                console.log('Request: '+JSON.stringify(name));
                try{
                    if(name==='preview_file')result=await preview(args.path,folder);
                    else if(name==='set_config_value')result=await changeConfig(engine,job,folder);
                    else result=await engine.callClientTool(name,args);
                }catch{result=error('Device could not complete this request. Check the path and local permissions.')}
            }
            if(!ending)await submit(job.id,result);
        }
    }finally{
        finish();
        awake?.kill();
        await Promise.allSettled([engine?.shutdown(),token?fetch(base+'/device/close',{method:'POST',headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(2200)}):undefined]);
        if(home)await fs.rm(home,{recursive:true,force:true}).catch(()=>{});
        console.log('Disconnected.');
    }
}
run().then(()=>process.exit(0)).catch(e=>{if(e.name!=='AbortError')console.error(e.message);process.exit(e.name==='AbortError'?0:1)});
