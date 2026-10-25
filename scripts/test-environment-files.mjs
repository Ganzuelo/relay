// Exercise the real container helper against an isolated filesystem, including malicious workspace entries.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const root=fs.mkdtempSync(path.resolve('scratch','environment-files-'));
await build({stdin:{contents:"export * from './src/main/sandbox/environmentFiles';",resolveDir:process.cwd()},outfile:path.join(root,'helper.cjs'),bundle:true,platform:'node',format:'cjs'});
const {ENVIRONMENT_FILES_PY}=createRequire(import.meta.url)(path.join(root,'helper.cjs'));
const workspace=path.join(root,'workspace');fs.mkdirSync(workspace);fs.mkdirSync(path.join(workspace,'demo'));
const script=ENVIRONMENT_FILES_PY.replace("'/home/agent'",JSON.stringify(workspace));
const request=q=>{const r=spawnSync('/usr/bin/python3',['-I','-c',script],{input:JSON.stringify(q),encoding:'utf8',maxBuffer:2*1024*1024});if(r.status!==0)throw new Error(r.stderr.trim().split('\n').at(-1));return JSON.parse(r.stdout);};
try{
 fs.writeFileSync(path.join(workspace,'demo','hello.py'),'print("hello")\n');
 assert.equal(request({action:'list',path:''}).entries[0].name,'demo');
 assert.equal(request({action:'preview',path:'demo/hello.py'}).text,'print("hello")\n');
 const binary=Buffer.from([0,1,255,128]);request({action:'upload',path:'demo/image.bin',data:binary.toString('base64')});assert.equal(request({action:'preview',path:'demo/image.bin'}).text,null);
 assert.deepEqual(Buffer.from(request({action:'download',path:'demo/image.bin'}).data,'base64'),binary);
 assert.throws(()=>request({action:'upload',path:'demo/image.bin',data:'eA=='}),/FileExists/);
 for(const name of ['../secret','/etc/passwd','demo/../hello','demo//hello','demo/./hello','bad\0name'])assert.throws(()=>request({action:'preview',path:name}));
 fs.writeFileSync(path.join(root,'outside'),'private');fs.symlinkSync(path.join(root,'outside'),path.join(workspace,'link'));
 fs.symlinkSync(root,path.join(workspace,'linked-folder'));
 assert.equal(request({action:'list',path:''}).entries.find(e=>e.name==='link').kind,'symlink');
 assert.throws(()=>request({action:'preview',path:'link'}));assert.throws(()=>request({action:'list',path:'linked-folder'}));assert.throws(()=>request({action:'download',path:'linked-folder/outside'}));assert.throws(()=>request({action:'upload',path:'linked-folder/injected',data:'eA=='}));
 spawnSync('mkfifo',[path.join(workspace,'pipe')]);assert.throws(()=>request({action:'download',path:'pipe'}),/regular files/);
 const odd=`quote'$(touch injected).txt`;request({action:'upload',path:odd,data:'eA=='});assert.equal(request({action:'preview',path:odd}).text,'x');assert.equal(fs.existsSync(path.join(workspace,'injected')),false);
 fs.writeFileSync(path.join(workspace,'large'),Buffer.alloc(512*1024+1,65));assert.equal(request({action:'preview',path:'large'}).truncated,true);assert.throws(()=>request({action:'download',path:'large'}),/512 KiB/);assert.throws(()=>request({action:'upload',path:'too-large',data:Buffer.alloc(512*1024+1).toString('base64')}),/512 KiB/);
 for(let i=0;i<501;i++)fs.writeFileSync(path.join(workspace,'demo',String(i)),'');const list=request({action:'list',path:'demo'});assert.equal(list.entries.length,500);assert.equal(list.truncated,true);
 console.log('PASS: file browsing, UTF-8 text and binary previews, binary round trips, no overwrite, traversal and symlink rejection, FIFO rejection, literal filenames, transfer and listing limits.');
}finally{fs.rmSync(root,{recursive:true,force:true});}

// Native dialogs are the only route to host files; verify cancellation and selected-file transfers.
const ipcRoot=fs.mkdtempSync(path.resolve('scratch','environment-file-ipc-'));
globalThis.__environmentDialogs={showOpenDialog:async()=>({canceled:true,filePaths:[]}),showSaveDialog:async()=>({canceled:true})};
await build({stdin:{contents:"export * from './src/main/sandbox/fileIpc';",resolveDir:process.cwd()},outfile:path.join(ipcRoot,'ipc.cjs'),bundle:true,platform:'node',format:'cjs',plugins:[{name:'dialog-fixture',setup(b){b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const dialog=globalThis.__environmentDialogs;',loader:'js'}));}}]});
const {registerEnvironmentFileIpc}=createRequire(import.meta.url)(path.join(ipcRoot,'ipc.cjs'));
const handlers=new Map(), fileCalls=[];
registerEnvironmentFileIpc((name,fn)=>handlers.set(name,fn),{environmentFiles:async(id,q)=>{assert.equal(id,'jim');fileCalls.push(q);if(q.action==='download')return {data:Buffer.from('download result').toString('base64')};return {};}});
try{
 assert.equal(await handlers.get('uploadEnvironmentFile')('jim','demo'),null);
 assert.equal(await handlers.get('downloadEnvironmentFile')('jim','demo/file.txt'),false);
 assert.equal(fileCalls.filter(q=>q.action==='upload').length,0);
 const source=path.join(ipcRoot,'selected.txt');fs.writeFileSync(source,'upload input');
 globalThis.__environmentDialogs.showOpenDialog=async()=>({canceled:false,filePaths:[source]});
 assert.equal(await handlers.get('uploadEnvironmentFile')('jim','demo'),'selected.txt');assert.deepEqual(fileCalls.at(-1),{action:'upload',path:'demo/selected.txt',data:Buffer.from('upload input').toString('base64')});
 const dest=path.join(ipcRoot,'saved.txt');fs.writeFileSync(dest,'old');globalThis.__environmentDialogs.showSaveDialog=async()=>({canceled:false,filePath:dest});assert.equal(await handlers.get('downloadEnvironmentFile')('jim','demo/file.txt'),true);assert.equal(fs.readFileSync(dest,'utf8'),'download result');
 fs.writeFileSync(source,Buffer.alloc(512*1024+1));await assert.rejects(handlers.get('uploadEnvironmentFile')('jim','demo'),/512 KiB/);
 await assert.rejects(handlers.get('uploadEnvironmentFile')('other','demo'));
 console.log('PASS: native file picker cancellation, explicit selected-file upload/download, bounded input, and invalid-agent rejection.');
}finally{fs.rmSync(ipcRoot,{recursive:true,force:true});delete globalThis.__environmentDialogs;}
