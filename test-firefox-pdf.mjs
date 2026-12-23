// Run after pack.mjs. Use an isolated home, never a developer's real browser data.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

if(process.platform!=='linux'||!existsSync('/usr/bin/firefox')){
    console.log('SKIP Linux Firefox unavailable');
    process.exit(0);
}
const dir=await mkdtemp(join(tmpdir(),'mydx-print-'));
const previous=process.cwd();
try{
    process.chdir(dir);
    Object.assign(process.env,{HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,
        DESKTOP_COMMANDER_DISABLE_TELEMETRY:'1'});
    const {parseMarkdownToPdf,findSystemChrome}=await import('./upstream/dist/tools/pdf/markdown.js');
    if(findSystemChrome()){
        console.log('SKIP system Chrome has priority');
    }else{
        const marker='MyDXFirefoxProof';
        const bytes=await parseMarkdownToPdf('# '+marker+'\n\nLocal print sample.',{
            basedir:dir,
            launch_options:{browser:'chrome',executablePath:'/invalid-test-browser',args:['--ignored-test-flag']},
        });
        assert.equal(Buffer.from(bytes).subarray(0,5).toString(),'%PDF-');
        const result=spawnSync('pdftotext',['-','-'],{input:bytes,encoding:'utf8',timeout:15000});
        if(result.error?.code==='ENOENT'){
            console.log('PASS Firefox produced PDF bytes. Text check skipped, pdftotext unavailable.');
        }else{
            assert.equal(result.status,0,result.stderr);
            assert.ok(result.stdout.includes(marker),'Missing Markdown heading');
            assert.ok(result.stdout.includes('Local print sample.'),'Missing paragraph');
            console.log('PASS Firefox rendered Markdown to PDF, heading and paragraph verified with pdftotext.',bytes.length,'bytes');
        }
    }
}finally{
    process.chdir(previous);
    await rm(dir,{recursive:true,force:true});
}
