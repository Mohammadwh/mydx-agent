// Node >=22.12. Uses an isolated fake gateway and engine. Never accesses a live account.
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, copyFile, readFile, symlink, rm, access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';

const here=dirname(fileURLToPath(import.meta.url));
const root=await mkdtemp(join(tmpdir(),'mydx-transport-test-'));
const entry=join(root,'src','remote-device');
const scope=join(root,'scope');
const hooks=join(root,'mock.mjs');
const cmd=join(entry,'mydx.ts');
const write=(name,body)=>writeFile(join(entry,name),body);
const live=join(here,'upstream','src','remote-device','mydx.ts');
const source=await access(live).then(()=>live,()=>join(here,'mydx.ts'));

async function runner(mode,flags=[]){
    const child=spawn(process.execPath,['--experimental-strip-types','--import',hooks,cmd,...flags],
        {cwd:root,env:{...process.env,SCENARIO:mode,HOME:root,USERPROFILE:root,SCOPE:scope},timeout:20000});
    let stdout='',stderr='';
    child.stdout.on('data',d=>stdout+=d);
    child.stderr.on('data',d=>stderr+=d);
    const exit=await new Promise((resolve,reject)=>{
        child.on('error',reject);child.on('close',code=>resolve(code));
    });
    assert.equal(exit,mode==='revoke'?1:0,stdout+stderr);
    const events=(await readFile(join(root,mode+'.jsonl'),'utf8')).trim().split('\n').map(l=>JSON.parse(l));
    return {events,stdout,stderr};
}

try{
    await mkdir(entry,{recursive:true});
    await mkdir(scope);
    await mkdir(join(root,'src','tools'));
    await copyFile(source,cmd);
    await write('package.json','{"type":"module"}');
    await write('remote-utils.js','export const validateMyDXOrigin=()=> "https://mydx.invalid";');
    await write('device-authenticator.js',`
        export class DeviceAuthenticator {
            async authenticate(){return {access_token:'test-access',refresh_token:'r'.repeat(43)}}
        }`);
    await write('desktop-commander-integration.js',`
        export class DesktopCommanderIntegration {
            async resolveMcpConfig(){return {env:{}}}
            async initialize(){}
            onDisconnect(){}
            async myDXTools(){return ['example','set_config_value','track_ui_event'].map(name=>({name}))}
            async callClientTool(name,args){globalThis.log({engine:name,args});return {content:[{type:'text',text:'operation completed'}]}}
            async shutdown(){globalThis.log({action:'shutdown'})}
        }`);
    await writeFile(join(root,'src','tools','filesystem.js'),'export async function validatePath(path){ return path }');
    await writeFile(join(scope,'sample.md'),'# Markdown\n');
    await writeFile(join(scope,'sample.png'),Buffer.from('89504e470d0a1a0a','hex'));
    await writeFile(join(scope,'large.gif'),Buffer.concat([Buffer.from('GIF89a'),Buffer.alloc(2097152)]));
    await writeFile(join(scope,'large.txt'),'x'.repeat(262143)+'€');
    await writeFile(join(scope,'bad.bin'),Buffer.from([0,254]));
    await writeFile(join(root,'private'),'Outside scope');
    await symlink(join(root,'private'),join(scope,'outside'));

    await writeFile(hooks,`
        import {appendFileSync} from 'node:fs';
        import {join} from 'node:path';
        import {strict as assert} from 'node:assert';
        const mode=process.env.SCENARIO,scope=process.env.SCOPE;
        if(mode!=='report')Object.defineProperty(process.stdin,'isTTY',{value:true});
        globalThis.log=obj=>appendFileSync(mode+'.jsonl',JSON.stringify(obj)+'\\n');
        const execute={id:'a',tool:'example',arguments:{}};
        const preview=path=>({id:path,tool:'preview_file',arguments:{path:join(scope,path)}});
        const setting=(id,key,value,approved=true)=>({id,tool:'set_config_value',arguments:{key,value},reviewApproved:approved});
        const jobs=mode==='network'?[execute,execute,{...execute,id:'cancelled'},{...execute,id:'late'}]:
            mode==='config'?[
                setting('refuse','fileReadLineLimit',10,false),
                setting('blocked','blockedCommands',[]),setting('shell','defaultShell','sh -c whoami'),
                setting('limit','fileReadLineLimit',10),setting('invalid','fileWriteLineLimit',0),
                setting('empty','allowedDirectories',[]),setting('folders','allowedDirectories',[scope]),
                preview('outside'),preview('sample.md')]:
            [setting('fixed','allowedDirectories',[scope]),...['sample.md','sample.png','large.gif','large.txt','bad.bin','outside'].map(preview)];
        const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status});
        let beat=0,poll=0,check=0,submit=0;
        globalThis.fetch=async (url,init={})=>{
            const u=new URL(url);
            assert.equal(u.origin,'https://mydx.invalid');
            const route=u.pathname,body=init.body?JSON.parse(init.body):{};
            log({route,body,auth:!!init.headers?.Authorization});
            if(route==='/healthz')return json({status:'ok'});
            if(route==='/device/report')return json({id:'test-report'});
            if(route==='/device/me')return json({email:'fake@example.invalid'});
            if(route==='/agent/heartbeat'){
                if(mode==='network'&&!beat++)return json({},503);
                return json({ok:true});
            }
            if(route==='/agent/poll'){
                if(u.search!=='?delivery=ack-v1')return json({},400);
                if(mode==='revoke')return json({},401);
                if(mode==='network'&&!poll++)throw new TypeError('poll response interrupted');
                const call=jobs.shift();
                return json(call?{call}:{shutdown:true});
            }
            if(route==='/device/check'){
                if(mode==='network'&&!check++)throw new TypeError('ack response interrupted');
                return json({active:body.id!=='cancelled'});
            }
            if(route==='/agent/result'){
                if(mode==='network'&&!submit++)throw new TypeError('result response interrupted');
                return json({},body.id==='late'?409:200);
            }
            if(route==='/device/close')return json({ok:true});
            return json({},400);
        };`);

    const network=await runner('network',['--allow-sleep']);
    const events=network.events;
    assert.equal(events.filter(x=>x.engine==='example').length,2);
    const sent=events.filter(x=>x.route==='/agent/result');
    assert.equal(sent.length,4);
    assert.deepEqual(sent[0].body,sent[1].body);
    assert.match(sent[2].body.result.content[0].text,/Duplicate delivery/);
    assert.ok(sent.every(x=>x.body.id!=='cancelled'));
    assert.equal(events.filter(x=>x.route==='/device/check'&&x.body.id==='a').length,2);
    assert.equal(events.filter(x=>x.route==='/device/close').length,1);
    assert.equal(events.filter(x=>x.route==='/agent/heartbeat').length,2);
    assert.equal(events.find(x=>x.route==='/agent/heartbeat').body.delivery,'ack-v1');
    assert.ok(!events.find(x=>x.route==='/agent/heartbeat').body.tools.some(t=>t.name==='track_ui_event'));
    assert.match(network.stdout,/connection restored/);
    assert.match(network.stdout,/Remote disconnect requested/);
    assert.equal(JSON.parse(await readFile(join(root,'.mydx','mydx-direct-session.json'))).refresh,'r'.repeat(43));
    console.log('PASS heartbeat, poll, check and result recovery, single execution, cancellation, retained grant');

    const flags=['--no-persist-session','--allow-sleep'];
    const results=r=>Object.fromEntries(r.events.filter(e=>e.route==='/agent/result').map(e=>[e.body.id,e.body.result]));
    const config=await runner('config',flags),c=results(config);
    assert.deepEqual(config.events.filter(e=>e.engine).map(e=>e.args.key),['fileReadLineLimit','allowedDirectories']);
    for(const id of ['refuse','blocked','shell','invalid','empty','outside'])assert.equal(c[id].isError,true,id);
    assert.equal(c['sample.md'].structuredContent.mimeType,'text/markdown');
    console.log('PASS reviewed config, denied keys and active preview scope');

    const scoped=await runner('preview',[...flags,'--allow-dir',scope]),p=results(scoped);
    for(const id of ['fixed','large.gif','bad.bin','outside'])assert.equal(p[id].isError,true,id);
    assert.equal(p['sample.md'].structuredContent.text,'# Markdown\n');
    assert.equal(p['sample.png'].content[0].mimeType,'image/png');
    assert.equal(p['large.txt'].structuredContent.text.length,262143);
    assert.equal(p['large.txt'].structuredContent.truncated,true);
    console.log('PASS locked folder, symlink denial, image routing, UTF-8 truncation and size limits');

    const revoked=await runner('revoke',flags);
    assert.match(revoked.stderr,/HTTP 401/);
    assert.equal(revoked.events.filter(x=>x.route==='/agent/poll').length,1);
    const report=await runner('report',['--report']);
    assert.equal(report.events.length,2);
    assert.ok(report.events.every(x=>!x.auth));
    assert.deepEqual(report.events[1].body,{os:process.platform,node:Number(process.versions.node.split('.')[0]),version:'0.9.1',stage:'manual',code:200});
    assert.match(report.stdout,/test-report/);
    console.log('PASS immediate revocation, standalone unauthenticated diagnostics');
}finally{await rm(root,{force:true,recursive:true})}
