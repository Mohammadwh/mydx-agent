import {readFileSync,writeFileSync,mkdtempSync,cpSync,chmodSync,rmSync,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=fileURLToPath(new URL('.',import.meta.url));
const src=join(root,'upstream'),out=join(root,'artifacts');
const run=(args,cwd,stdio='inherit')=>execFileSync('npm',args,{cwd,stdio,encoding:'utf8'});
const p=JSON.parse(readFileSync(join(src,'package.json'),'utf8'));
if(!existsSync(join(src,'node_modules')))throw Error('Run npm ci in upstream first.');
rmSync(join(src,'dist'),{recursive:true,force:true});
run(['run','build'],src);
const dir=mkdtempSync(join(tmpdir(),'mydx-pack-'));
try{
 const manifest={name:'mydx',version:p.version,description:'MyDX terminal agent for your own computers. Based on Desktop Commander MCP.',license:'MIT',type:'module',engines:p.engines,bin:{mydx:'dist/remote-device/mydx.js'},files:['dist','LICENSE','README.md'],repository:{type:'git',url:'git+https://github.com/Mohammadwh/mydx-agent.git'},homepage:'https://mcp.skyfalcon.ir/',bugs:{url:'https://github.com/Mohammadwh/mydx-agent/issues'},dependencies:p.dependencies,optionalDependencies:p.optionalDependencies,publishConfig:{access:'public',registry:'https://registry.npmjs.org/'}};
 writeFileSync(join(dir,'package.json'),JSON.stringify(manifest,null,2)+'\n');
 cpSync(join(src,'dist'),join(dir,'dist'),{recursive:true});
 chmodSync(join(dir,manifest.bin.mydx),0o755);
 cpSync(join(src,'LICENSE'),join(dir,'LICENSE'));
 cpSync(join(root,'README.md'),join(dir,'README.md'));
 mkdirSync(out,{recursive:true});
 const output=JSON.parse(run(['pack','--ignore-scripts','--json','--pack-destination',out],dir,'pipe'));
 const report=Array.isArray(output)?output[0]:output.files?output:Object.values(output)[0];
 if(report.name!=='mydx'||!report.files.some(f=>f.path===manifest.bin.mydx)||report.files.some(f=>!(/^(LICENSE|README\.md|package\.json|dist\/[\w./-]+\.(js|json|ts|css|html|mjs|cjs))$/.test(f.path))||/node_modules|\.env|client_secret|\.pem|\.key$|\.sqlite|\.npmrc|ssh\.txt/i.test(f.path)))throw Error('Unexpected artifact contents');
 const file=resolve(out,report.filename);
 const sha=createHash('sha256').update(readFileSync(file)).digest('hex');
 console.log('Verified',report.name,report.version,report.entryCount,'files',report.size,'bytes',sha);
}finally{rmSync(dir,{recursive:true,force:true})}
