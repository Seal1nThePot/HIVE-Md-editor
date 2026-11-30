import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import {workspaceBuildPaths} from '../desktop/backendProcess.mjs';

// Exercise the shipped C# Program, never the retained JavaScript store or a forwarding service.
const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const paths=workspaceBuildPaths(project);
const evidenceRoot=path.join(paths.work,'evidence','storage-contract');
const run=path.join(evidenceRoot,new Date().toISOString().replace(/[:.]/g,'-')+'-'+process.pid);
const sourceExe=path.resolve(process.env.HIVE_VERIFY_BACKEND||path.join(paths.dotnet,'bin','Hive.Backend','debug','Hive.Backend.exe'));
const runtime=path.join(run,'runtime');
const data=path.join(run,'data'),docs=path.join(data,'documents'),state=path.join(data,'state'),appData=path.join(data,'appdata');
const report={startedAt:new Date().toISOString(),project,sourceExe,run,backend:'C# Program via direct process and HTTP',passed:[],failed:[],unavailable:[],routes:{},processes:[],binaryFiles:[],requests:0};
const alive=new Set();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const write=async(file,value)=>{assert.ok(path.resolve(file).startsWith(path.resolve(run)+path.sep)||path.resolve(file)===path.join(evidenceRoot,'latest.json'),'write must stay in this isolated run');await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,Buffer.isBuffer(value)||typeof value==='string'?value:JSON.stringify(value,null,2));};
const exists=file=>fs.stat(file).then(()=>true,()=>false);
const json=file=>fs.readFile(file,'utf8').then(JSON.parse);
const checked=async(name,routes,action)=>{try{await action();report.passed.push({name,routes});console.log('PASS '+name);}catch(error){report.failed.push({name,routes,error:error.stack});console.error('FAIL '+name+'\n'+error.stack);process.exitCode=1;}finally{await write(path.join(run,'result.json'),report);}};
let service,workspace;

function routeRecord(route,method,status){const key=method+' '+route.split('?')[0];const record=report.routes[key]??={requests:0,statuses:{}};record.requests++;record.statuses[status]=(record.statuses[status]||0)+1;report.requests++;}
async function api(route,body,expected=200,options={}){
 const method=options.method??(body===undefined?'GET':'POST');
 const headers={...(body===undefined?{}:{'content-type':'application/json'}),...(workspace?{'x-hive-workspace':workspace.id}:{}),...options.headers};
 const response=await fetch(service.base+'/api'+route,{method,headers,body:options.raw??(body===undefined?undefined:JSON.stringify(body)),signal:AbortSignal.timeout(15000)});
 routeRecord(route,method,response.status);const bytes=Buffer.from(await response.arrayBuffer());let value;try{value=JSON.parse(bytes.toString());}catch{value=bytes;}
 assert.ok((Array.isArray(expected)?expected:[expected]).includes(response.status),`${method} ${route}: expected ${expected}, got ${response.status}: ${Buffer.isBuffer(value)?value.toString().slice(0,250):JSON.stringify(value)}`);
 assert.equal(response.headers.get('cache-control'),'no-store');
 return options.response?{response,value,bytes}:value;
}
async function launch(extra={},tag='main'){
 const child=spawn(path.join(runtime,path.basename(sourceExe)),[],{cwd:project,windowsHide:true,env:{...process.env,HIVE_PROJECT:project,HIVE_PORT:'0',HIVE_PIPE:'1',HIVE_DESKTOP_SHELL:'',HIVE_API_KEY:'',HIVE_DOCUMENTS:docs,HIVE_STATE_DIR:state,HIVE_APP_DATA_DIR:appData,HIVE_TEMPLATES_DIR:path.join(data,'templates'),HIVE_TEMPLATES_SOURCE:path.join(project,'templates'),TEMP:path.join(run,'temp'),TMP:path.join(run,'temp'),...extra},stdio:['pipe','pipe','pipe']});
 const record={tag,pid:child.pid,startedAt:new Date().toISOString(),stdout:'',stderr:''};report.processes.push(record);alive.add(child);
 child.stdout.on('data',d=>record.stdout+=d.toString());child.stderr.on('data',d=>record.stderr+=d.toString());
 const done=new Promise(resolve=>child.once('exit',(code,signal)=>{record.exitCode=code;record.signal=signal;record.exitedAt=new Date().toISOString();alive.delete(child);resolve({code,signal});}));
 for(let i=0;i<300;i++){
  const match=/\{"type":"hive-ready","port":(\d+),"pid":(\d+)\}/.exec(record.stdout);
  if(match){assert.equal(Number(match[2]),child.pid);return {child,record,done,base:'http://127.0.0.1:'+match[1]};}
  if(child.exitCode!==null)throw Error('backend failed to start: '+record.stdout+' '+record.stderr);await delay(50);
 }
 child.kill();throw Error('backend startup timed out: '+record.stdout+' '+record.stderr);
}
async function stop(instance=service,eof=false){if(!instance||instance.child.exitCode!==null)return;const start=Date.now();if(eof)instance.child.stdin.end();else instance.child.stdin.write(JSON.stringify({type:'hive-shutdown'})+'\n');let timeout;const result=await Promise.race([instance.done,new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),8000);})]);clearTimeout(timeout);if(!result){instance.child.kill();throw Error('C# backend failed to drain within 8 seconds');}assert.equal(result.code,0);instance.record.shutdownMs=Date.now()-start;}
async function restart(tag='restart'){await stop();service=await launch({},tag);workspace=await api('/workspace');}
async function save(file,text,baseline=null,extra={}){return api('/file',{path:file,text,baseline,eol:'LF',bom:false,...extra});}
const document=file=>api('/file?path='+encodeURIComponent(file));
const annotations=file=>api('/annotations?source=document&file='+encodeURIComponent(file));
const outline=file=>api('/writing-outline?file='+encodeURIComponent(file));
const entry=(id,actor,second)=>({id,actor,file:'legacy.md',createdAt:new Date(Date.UTC(2026,10,19,12,0,second)).toISOString(),label:'正文编辑',kind:'text',status:'applied',changes:{text:[{from:0,before:'旧',after:'新',contextBefore:'',contextAfter:'文'}]}});
const node={id:'node-1',title:'第一幕',description:'场景目标',level:1,targetHeading:null};
const annotation=(file,id='annotation-1')=>({id,source:'document',file,from:0,to:2,original:'旧文',note:'保留备注',stale:false,createdAt:'2026-11-19T12:00:00.000Z',order:3});

await fs.mkdir(run,{recursive:true});await fs.mkdir(runtime,{recursive:true});await fs.mkdir(path.join(run,'temp'),{recursive:true});
await fs.cp(path.dirname(sourceExe),runtime,{recursive:true});
for(const name of (await fs.readdir(runtime)).sort()){const target=path.join(runtime,name);if((await fs.stat(target)).isFile())report.binaryFiles.push({name,bytes:(await fs.stat(target)).size,sha256:hash(await fs.readFile(target))});}
// Public 0.1.8 disk formats only, constructed here; no user documents, model keys or credentials.
await write(path.join(docs,'legacy.md'),'旧文\n第二行');
await write(path.join(state,'workspace.json'),{root:docs,autoSave:false,revision:4,repositories:[]});
const legacyScratch=Buffer.from('\uFEFF旧草稿\r\n保留格式\r\n');await write(path.join(state,'scratch.md'),legacyScratch);
await write(path.join(state,'text-annotations.json'),{'document:legacy.md':{revision:2,fingerprint:hash('旧文\n第二行'),items:[annotation('legacy.md')]}});
await write(path.join(state,'writing-outline-nodes.json'),{'legacy.md':{revision:3,initialized:true,nodes:[node]}});
await write(path.join(state,'writing-outlines.json'),{'legacy.md':{'旧标题':'已有说明'}});
await write(path.join(state,'history.json'),{revision:1,limits:{human:100,ai:100},entries:[entry('legacy-entry','human',0)],snapshots:[]});
await write(path.join(docs,'identity-folder/dated.md'),'跨语言创建时间');
const legacyTimes={};for(const [relative,createdAt] of [['identity-folder',1600000000123],['identity-folder/dated.md',1600000000456]]){const stat=await fs.stat(path.join(docs,relative));legacyTimes[relative]={dev:stat.dev,ino:stat.ino,birthtimeMs:stat.birthtimeMs,createdAt};}await write(path.join(state,'file-times.json'),legacyTimes);report.legacyNodeFileTimes=legacyTimes;
// Native FILETIME → double milliseconds can round differently in libuv and .NET.
// Several real identities make this cross-language boundary reliable to exercise.
for(let index=0;index<12;index++){const folder='identity-sample-'+String(index).padStart(2,'0');await write(path.join(docs,folder,'dated.md'),'跨语言真实身份 '+index);for(const [relative,createdAt] of [[folder,1600000010000+index],[folder+'/dated.md',1600000020000+index]]){const stat=await fs.stat(path.join(docs,relative));legacyTimes[relative]={dev:stat.dev,ino:stat.ino,birthtimeMs:stat.birthtimeMs,createdAt};}await delay(1);}await write(path.join(state,'file-times.json'),legacyTimes);

try{
service=await launch();workspace=await api('/workspace');
await checked('direct C# process identity and 0.1.8 public disk fixtures load', ['/health','/workspace','/scratch','/annotations','/writing-outline','/outline','/history'],async()=>{
 const health=await api('/health');assert.equal(health.pid,service.child.pid);assert.equal(health.backend,'dotnet');report.health=health;assert.equal(workspace.revision,4);assert.equal(workspace.autoSave,false);
 assert.equal((await api('/scratch')).text,'旧草稿\n保留格式\n');assert.deepEqual(await fs.readFile(path.join(docs,'自由草稿.md')),legacyScratch);assert.deepEqual(await fs.readFile(path.join(state,'scratch.md')),legacyScratch);
 assert.equal((await annotations('legacy.md')).revision,2);assert.deepEqual((await outline('legacy.md')).nodes,[node]);assert.deepEqual(await api('/outline?file=legacy.md'),{'旧标题':'已有说明'});assert.equal((await api('/history')).entries[0].id,'legacy-entry');
});
await checked('document and scratch preserve BOM/CRLF bytes, detect stale and serialize concurrent writes', ['/file','/scratch','/workspace/sync','/tree'],async()=>{
 const raw=Buffer.from('\uFEFF旧文\r\n😀 第二行\r\n');await write(path.join(docs,'format.md'),raw);const read=await document('format.md');assert.equal(read.hash,hash(raw));assert.equal(read.eol,'CRLF');assert.equal(read.bom,true);assert.equal(read.text,'旧文\n😀 第二行\n');
 const saved=await save('format.md',read.text+'第三行\n',read.hash,{eol:read.eol,bom:read.bom});const disk=await fs.readFile(path.join(docs,'format.md'));assert.equal(saved.hash,hash(disk));assert.equal(disk.toString(),'\uFEFF旧文\r\n😀 第二行\r\n第三行\r\n');await api('/file',{path:'format.md',text:'stale',baseline:read.hash},409);assert.deepEqual(await fs.readFile(path.join(docs,'format.md')),disk);
 const results=await Promise.all(['winner A','winner B'].map(text=>api('/file',{path:'format.md',text,baseline:saved.hash,eol:'CRLF',bom:true},[200,409])));assert.equal(results.filter(x=>x.hash).length,1);assert.equal(results.filter(x=>x.error).length,1);
 const scratch=await api('/scratch');await api('/scratch',{text:'草稿更新\n第二行\n',baseline:scratch.hash});assert.equal((await fs.readFile(path.join(docs,'自由草稿.md'))).toString(),'\uFEFF草稿更新\r\n第二行\r\n');await api('/scratch',{text:'不能覆盖',baseline:scratch.hash},409);
 const latest=await document('format.md');const sync=await api('/workspace/sync',{paths:['format.md','missing.md'],baselines:{'format.md':latest.hash}});assert.equal(sync.files[0].unchanged,true);assert.ok(!('text' in sync.files[0]));assert.ok(sync.files[1].error);assert.ok(sync.entries);assert.equal(sync.workspace.id,workspace.id);assert.ok((await api('/tree?refresh=1')).entries.some(x=>x.path==='format.md'));
});
await checked('Node 0.1.8 file and directory identity retains authored creation times across C# remap/restart; external replacement resets them', ['/tree','/rename','/explorer'],async()=>{
 const flat=entries=>entries.flatMap(item=>[item,...flat(item.children||[])]);let tree=flat((await api('/tree?refresh=1')).entries);for(const [relative,value] of Object.entries(legacyTimes))assert.equal(tree.find(x=>x.path===relative).createdAt,value.createdAt,'Node→C# identity mismatch: '+relative);
 const source=await document('identity-folder/dated.md');await api('/rename',{from:'identity-folder/dated.md',to:'identity-folder/renamed.md',baseline:source.hash});const deleted=await api('/explorer',{action:'trash',path:'identity-folder'});await api('/explorer',{action:'restore',id:deleted.id});await restart('cross-language-times');tree=flat((await api('/tree?refresh=1')).entries);assert.equal(tree.find(x=>x.path==='identity-folder').createdAt,1600000000123);assert.equal(tree.find(x=>x.path==='identity-folder/renamed.md').createdAt,1600000000456);
 const replacement=path.join(docs,'replacement.tmp');await write(replacement,'全新文件身份');await fs.rename(replacement,path.join(docs,'identity-folder/renamed.md'));tree=flat((await api('/tree?refresh=1')).entries);const actual=tree.find(x=>x.path==='identity-folder/renamed.md').createdAt;assert.notEqual(actual,1600000000456);assert.ok(Math.abs(actual-(await fs.stat(path.join(docs,'identity-folder/renamed.md'))).birthtimeMs)<1,'replacement should use its own birth time');report.externalReplacementCreatedAt=actual;
});
await checked('annotation and outline revisions remap through rename; later metadata failure rolls back all earlier changes', ['/annotations','/writing-outline','/outline','/rename','/folder','/explorer'],async()=>{
 await api('/annotations',{source:'document',file:'legacy.md',revision:2,fingerprint:hash('旧文\n第二行'),items:[annotation('legacy.md')]});await api('/annotations',{source:'document',file:'legacy.md',revision:2,fingerprint:hash('x'),items:[]},409);
 await api('/writing-outline',{file:'legacy.md',revision:3,nodes:[{...node,description:'已更新'}]});await api('/writing-outline',{file:'legacy.md',revision:3,nodes:[]},409);await api('/outline',{file:'legacy.md',key:'新增标题',description:'新说明'});
 const before=await document('legacy.md');await api('/folder',{path:'章节'});await api('/rename',{from:'legacy.md',to:'章节/renamed.md',baseline:before.hash});assert.equal((await annotations('章节/renamed.md')).items[0].file,'章节/renamed.md');assert.equal((await outline('章节/renamed.md')).revision,4);assert.equal((await api('/outline?file='+encodeURIComponent('章节/renamed.md')))['新增标题'],'新说明');
 await api('/explorer',{action:'rename',path:'章节',name:'新章节'});assert.equal((await annotations('新章节/renamed.md')).items[0].file,'新章节/renamed.md');
 const nodesFile=path.join(state,'writing-outline-nodes.json');const all=await json(nodesFile);all['collision.md']={revision:1,initialized:true,nodes:[]};await write(nodesFile,all);
 const metadataFiles=['text-annotations.json','writing-outline-nodes.json','writing-outlines.json'];const snapshots=await Promise.all(metadataFiles.map(n=>fs.readFile(path.join(state,n))));const current=await document('新章节/renamed.md');await api('/rename',{from:'新章节/renamed.md',to:'collision.md',baseline:current.hash},400);assert.ok(!await exists(path.join(docs,'collision.md')));assert.equal((await document('新章节/renamed.md')).hash,current.hash);for(let n=0;n<metadataFiles.length;n++)assert.deepEqual(await fs.readFile(path.join(state,metadataFiles[n])),snapshots[n]);
 await api('/explorer',{action:'create',type:'folder',parent:'',name:'目标'});await api('/explorer',{action:'move',path:'新章节',parent:'目标'});assert.equal((await annotations('目标/新章节/renamed.md')).items[0].file,'目标/新章节/renamed.md');const copy=await api('/explorer',{action:'duplicate',path:'目标/新章节/renamed.md'});assert.equal((await document(copy.path)).text,current.text);await api('/explorer',{action:'create',type:'file',parent:'目标',name:'新建文稿.md'});await api('/explorer',{action:'create',type:'file',parent:'目标',name:'新建文稿.md'},409);
});
await checked('history actor limits, status compare-and-set, duplicate IDs and full snapshots persist on restart', ['/history','/history/limits','/history/entries','/history/status','/history/snapshots'],async()=>{
 await api('/history/limits',{human:2,ai:1});for(const [id,actor,second] of [['h1','human',1],['a1','ai',2],['h2','human',3],['a2','ai',4],['h3','human',5]])await api('/history/entries',entry(id,actor,second));let latest=await api('/history');assert.deepEqual(latest.entries.map(x=>x.id),['h3','a2','h2']);assert.ok(latest.entries.every(x=>x.sections&&!x.changes));const revision=latest.revision;await api('/history/entries',entry('h3','human',6));assert.equal((await api('/history')).revision,revision);
 const status=await Promise.all([api('/history/status',{id:'a2',status:'reverted',expectedStatus:'applied'},[200,409]),api('/history/status',{id:'a2',status:'reverted',expectedStatus:'applied'},[200,409])]);assert.equal(status.filter(x=>x.error).length,1);assert.equal((await api('/history/entries/a2')).status,'reverted');
 const snapshot={id:'checkpoint',actor:'human',file:'目标/新章节/renamed.md',createdAt:'2026-11-19T12:00:09.000Z',label:'未保存检查点',text:'---\ntitle: retained\n---\n未保存正文😀',outline:{revision:4,initialized:true,nodes:[node]}};await api('/history/snapshots',snapshot);await api('/history/limits',{human:0,ai:0});assert.deepEqual((await api('/history')).entries,[]);assert.deepEqual(await api('/history/snapshots/checkpoint'),snapshot);await api('/history/limits',{human:1001,ai:1},400);
 const bytes=await fs.readFile(path.join(state,'history.json'));await restart('history-restart');assert.deepEqual(await api('/history/snapshots/checkpoint'),snapshot);assert.deepEqual(await fs.readFile(path.join(state,'history.json')),bytes);assert.equal((await annotations('目标/新章节/renamed.md')).revision,3);
});
await checked('references combine saved folders, attachments and unsaved UTF-16 text within budget', ['/references/attachments','/references/resolve'],async()=>{
 await save('refs/one.md','磁盘旧内容');await save('refs/two.md','第二份参考');const attachment=await api('/references/attachments?name='+encodeURIComponent('外部资料.md'),undefined,200,{method:'POST',headers:{'content-type':'application/octet-stream'},raw:Buffer.from('\uFEFF外部附件\r\n第二行')});assert.equal(attachment.type,'attachment');
 const resolved=await api('/references/resolve',{sources:[{type:'folder',path:'refs'},{type:'file',path:'refs/one.md'},attachment,attachment],budget:11,currentFile:'refs/two.md',overrides:[{path:'refs/one.md',text:'未保存😀正文',characters:7}]});assert.equal(resolved.files[0].unsaved,true);assert.equal(resolved.files[0].text,'未保存😀正文');assert.equal(resolved.files.reduce((n,f)=>n+f.text.length,0),11);assert.ok(resolved.warnings.some(x=>x.includes('当前正文')));assert.ok(resolved.warnings.some(x=>x.includes('截短')));assert.equal(resolved.sources.filter(x=>x.type==='attachment').length,1);
 const noSpace=await api('/references/resolve',{sources:[{type:'file',path:'refs/one.md'}],budget:0});assert.deepEqual(noSpace.files,[]);assert.ok(noSpace.warnings.some(x=>x.includes('空间已满')));await api('/references/resolve',{sources:[{type:'file',path:'missing.md'}],budget:20},400);await api('/references/resolve',{sources:[],budget:60001},400);await api('/references/attachments/'+attachment.id,undefined,200,{method:'DELETE'});await api('/references/resolve',{sources:[attachment],budget:100},400);
});
await checked('image and Markdown imports use real bytes, exclude code references, and survive trash/restore', ['/import','/import/image','/import/references','/images','/image-file/info','/image-file','/explorer','/explorer/trash/document'],async()=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');const binary=(route,raw,status=200)=>api(route,undefined,status,{method:'POST',headers:{'content-type':'application/octet-stream'},raw});
 const imported=await binary('/import?name=sample.png',png);assert.equal(imported.kind,'image');assert.equal((await binary('/import?name=sample.png',png)).path,'导入的图片/sample-2.png');assert.ok((await api('/import')).some(x=>x.path===imported.path));await binary('/import?name=wrong.jpg',png,400);await binary('/import?name=bad.md',Buffer.from([255,254,0]),400);const md=await binary('/import?name='+encodeURIComponent('导入.md'),Buffer.from('导入正文'));assert.equal((await document(md.path)).text,'导入正文');
 const text=`![真实](${imported.path})\n\n\`![代码](${imported.path})\`\n\n~~~md\n![围栏](${imported.path})\n~~~\n\n![引用][saved]\n\n[saved]: ${imported.path}\n`;await save('image-note.md',text);const refs=await api('/import/references?path='+encodeURIComponent(imported.path));assert.equal(refs.scope,'saved-markdown');assert.deepEqual(refs.matches.find(x=>x.path==='image-note.md').lines,[1,9]);
 const inserted=await binary('/images?document=image-note.md&name=inside.png',png);assert.equal(inserted.reference,'image-notepic/inside.png');const image=await api('/images?workspace='+workspace.id+'&document=image-note.md&path='+encodeURIComponent(inserted.reference),undefined,200,{response:true});assert.deepEqual(image.bytes,png);assert.equal(image.response.headers.get('x-content-type-options'),'nosniff');assert.ok(image.response.headers.get('content-security-policy').includes('sandbox'));assert.equal((await api('/image-file/info?path='+encodeURIComponent(inserted.path))).bytes,png.length);await api('/image-file?workspace=wrong&path='+encodeURIComponent(inserted.path),undefined,409);
 const direct=await api('/import/image?path='+encodeURIComponent(imported.path),undefined,200,{response:true});assert.deepEqual(direct.bytes,png);const trashed=await api('/explorer',{action:'trash',path:imported.path});assert.ok(!await exists(path.join(docs,imported.path)));await api('/explorer',{action:'restore',id:trashed.id});assert.deepEqual(await fs.readFile(path.join(docs,imported.path)),png);
 const note=await api('/explorer',{action:'trash',path:'image-note.md'});assert.equal((await api('/explorer/trash/document?id='+note.id)).text,text);await api('/explorer',{action:'restore',id:note.id});
});
await checked('trash preview rejects changed content and one-shot tokens; Windows partial deletion can be retried', ['/explorer/trash','/explorer/trash/preview','/explorer/trash/purge','/explorer/trash/delete'],async()=>{
 await save('trash-note.md','待删除');const trashed=await api('/explorer',{action:'trash',path:'trash-note.md'});const preview=await api('/explorer/trash/preview',{days:0});assert.ok(preview.items.some(x=>x.id===trashed.id));await write(path.join(docs,'.hive-trash',trashed.id),'外部改动');await api('/explorer/trash/purge',{token:preview.token},409);assert.ok(await exists(path.join(docs,'.hive-trash',trashed.id)));await api('/explorer/trash/purge',{token:preview.token},409);await api('/explorer/trash/preview',{days:1},400);
 const fresh=await api('/explorer/trash/preview',{days:0});const purged=await api('/explorer/trash/purge',{token:fresh.token});assert.ok(purged.deletedIds.includes(trashed.id));await api('/explorer/trash/purge',{token:fresh.token},409);
 await save('partial/a.md','first');await save('partial/z.md','locked');const folder=await api('/explorer',{action:'trash',path:'partial'});const lockTarget=path.join(docs,'.hive-trash',folder.id,'z.md');
 if(process.platform!=='win32'){report.unavailable.push({name:'partial-delete-retry',reason:'requires Windows file sharing locks'});return;}
 const ps=`$stream=[System.IO.File]::Open('${lockTarget.replaceAll("'","''")}',[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::Read);[Console]::WriteLine('LOCK_READY');[Console]::ReadLine() | Out-Null;$stream.Dispose()`;const locker=spawn('powershell.exe',['-NoProfile','-Command',ps],{windowsHide:true,stdio:['pipe','pipe','pipe']});alive.add(locker);let output='';locker.stdout.on('data',d=>output+=d);let lockError='';locker.stderr.on('data',d=>lockError+=d);const lockDone=new Promise(r=>locker.once('exit',()=>{alive.delete(locker);r();}));
 try{for(let n=0;n<100&&!output.includes('LOCK_READY');n++){if(locker.exitCode!==null)throw Error(lockError);await delay(30);}assert.ok(output.includes('LOCK_READY'),'failed to acquire deliberate Windows lock');const partial=await api('/explorer/trash/delete',{ids:[folder.id]});report.partialDelete={first:partial};assert.equal(partial.failed[0].partialDataDeleted,true);assert.ok(!await exists(path.join(docs,'.hive-trash',folder.id,'a.md')));assert.ok(await exists(lockTarget));assert.ok((await api('/explorer/trash')).some(x=>x.id===folder.id));}finally{locker.stdin.end('\n');await lockDone;}
 const retry=await api('/explorer/trash/delete',{ids:[folder.id]});report.partialDelete.retry=retry;assert.deepEqual(retry.deletedIds,[folder.id]);assert.deepEqual(retry.failed,[]);await api('/explorer/trash/delete',{ids:[folder.id]},404);
});
await checked('repository switching, stale ownership, registration, removal and restart preserve files and per-repository state', ['/workspace','/workspace/repositories','/scratch','/file','/annotations'],async()=>{
 const original=workspace;const other=path.join(data,'other-repository');await fs.mkdir(other,{recursive:true});workspace=await api('/workspace/repositories',{action:'add',revision:workspace.revision,root:other});const otherId=workspace.repositories.find(x=>x.root===other).id;workspace=await api('/workspace/repositories',{action:'rename',revision:workspace.revision,id:otherId,name:'独立仓库'});workspace=await api('/workspace',{root:other,autoSave:true,revision:workspace.revision});assert.equal(workspace.id,otherId);await api('/file?path=format.md',undefined,409,{headers:{'x-hive-workspace':original.id}});assert.equal((await api('/scratch')).text,'');await api('/scratch',{text:'独立仓草稿',baseline:null});await save('isolated.md','独立仓正文');await api('/annotations',{source:'document',file:'isolated.md',revision:0,fingerprint:hash('独立仓正文'),items:[]});
 await restart('repository-restart');assert.equal(workspace.id,otherId);assert.equal((await api('/scratch')).text,'独立仓草稿');assert.equal((await annotations('isolated.md')).revision,1);workspace=await api('/workspace/repositories',{action:'remove',revision:workspace.revision,id:otherId});assert.equal(workspace.id,original.id);assert.equal(workspace.root,docs);assert.equal(await fs.readFile(path.join(other,'isolated.md'),'utf8'),'独立仓正文');assert.equal((await api('/scratch')).text,'草稿更新\n第二行\n');await api('/workspace/repositories',{action:'remove',revision:workspace.revision,id:workspace.defaultRepositoryId},400);await api('/workspace',{root:other,revision:workspace.revision-1},409);
 await restart('removal-restart');assert.equal(workspace.root,docs);assert.ok(!workspace.repositories.some(x=>x.id===otherId));assert.ok(await exists(path.join(state,'workspaces',otherId,'text-annotations.json')));
});
await checked('corrupt history and metadata fail closed and retain exact original bytes across requests and restart', ['/history','/history/entries','/annotations'],async()=>{
 await stop();const historyFile=path.join(state,'history.json'),backup=await fs.readFile(historyFile),bad=Buffer.from('{"revision":');await write(historyFile,bad);service=await launch({},'corrupt-history');workspace=await api('/workspace');await api('/history',undefined,500);await api('/history/entries',entry('must-not-store','human',9),500);assert.deepEqual(await fs.readFile(historyFile),bad);await stop();await write(historyFile,backup);service=await launch({},'restored-history');workspace=await api('/workspace');assert.equal((await api('/history')).snapshots[0].id,'checkpoint');
 const metadata=path.join(state,'text-annotations.json'),good=await fs.readFile(metadata);await write(metadata,'{');await api('/annotations?source=document&file='+encodeURIComponent('目标/新章节/renamed.md'),undefined,500);assert.equal(await fs.readFile(metadata,'utf8'),'{');await write(metadata,good);
});
await checked('path traversal, junctions, JSON/body limits, host/origin and unknown API enforce HTTP boundary', ['/file','/folder','/references/attachments','/health','/unknown-contract-route'],async()=>{
 for(const bad of ['../outside.md','a/../../outside.md','.hidden.md','C:\\outside.md','bad?.md'])await api('/file?path='+encodeURIComponent(bad),undefined,400);const outside=path.join(data,'outside');await fs.mkdir(outside,{recursive:true});await write(path.join(outside,'marker.md'),'untouched');const junction=path.join(docs,'linked');await fs.symlink(outside,junction,'junction');await api('/file?path=linked/marker.md',undefined,400);assert.equal(await fs.readFile(path.join(outside,'marker.md'),'utf8'),'untouched');
 await api('/file',undefined,400,{method:'POST',headers:{'content-type':'application/json'},raw:'{'});await api('/file',undefined,400,{method:'POST',headers:{'content-type':'application/json'},raw:'[]'});await api('/file',undefined,413,{method:'POST',headers:{'content-type':'application/json'},raw:JSON.stringify({text:'x'.repeat(3*1024*1024)})});await api('/references/attachments?name=large.md',undefined,413,{method:'POST',headers:{'content-type':'application/octet-stream'},raw:Buffer.alloc(2_000_001)});
 // Origin/Host rejection occurs before no-store is assigned in the established contract.
 for(const headers of [{origin:'https://untrusted.example'},{host:'untrusted.example'}]){const result=await new Promise((resolve,reject)=>{const request=http.get(service.base+'/api/health',{headers},response=>{let text='';response.on('data',d=>text+=d);response.on('end',()=>resolve({status:response.statusCode,text}));});request.on('error',reject);});routeRecord('/health','GET',result.status);assert.equal(result.status,403,JSON.stringify({headers,result}));}
 await api('/unknown-contract-route',undefined,404);const response=await fetch(service.base+'/api/health',{method:'HEAD'});assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,0);routeRecord('/health','HEAD',response.status);
});
await checked('occupied/invalid ports fail startup; managed shutdown and parent pipe EOF exit the business process', ['process:HIVE_PORT','process:hive-shutdown','process:stdin-EOF'],async()=>{
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const occupied=listener.address().port;
 for(const [port,tag] of [[String(occupied),'occupied-port'],['invalid','invalid-port']]){
  const child=spawn(path.join(runtime,path.basename(sourceExe)),[],{cwd:project,windowsHide:true,env:{...process.env,HIVE_PROJECT:project,HIVE_PORT:port,HIVE_PIPE:'1',HIVE_API_KEY:'',HIVE_DOCUMENTS:path.join(data,tag,'docs'),HIVE_STATE_DIR:path.join(data,tag,'state'),HIVE_APP_DATA_DIR:path.join(data,tag,'appdata'),HIVE_TEMPLATES_DIR:path.join(data,tag,'templates')},stdio:['pipe','pipe','pipe']});alive.add(child);let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);let timer;const result=await Promise.race([new Promise(resolve=>child.on('exit',code=>{alive.delete(child);resolve(code);})),new Promise(resolve=>{timer=setTimeout(()=>{child.kill();resolve(null);},8000);})]);clearTimeout(timer);assert.notEqual(result,null,'invalid or occupied port must terminate');assert.notEqual(result,0);report.processes.push({tag,pid:child.pid,exitCode:result,output});
 }await new Promise(r=>listener.close(r));await stop();service=await launch({},'parent-eof');workspace=await api('/workspace');const pid=service.child.pid;await stop(service,true);assert.equal(service.record.exitCode,0);report.parentPipeExit={pid,shutdownMs:service.record.shutdownMs};
});
}catch(error){report.error=error.stack;process.exitCode=1;}finally{
 try{await stop();}catch(error){report.failed.push({name:'final shutdown',error:error.stack});process.exitCode=1;}
 for(const child of alive){child.kill();}
 report.completedAt=new Date().toISOString();report.passCount=report.passed.length;report.failCount=report.failed.length;report.unavailableCount=report.unavailable.length;report.routeMethodCount=Object.keys(report.routes).length;
 await write(path.join(run,'result.json'),report);await write(path.join(evidenceRoot,'latest.json'),{run,result:path.join(run,'result.json'),passed:report.passCount,failed:report.failCount,unavailable:report.unavailableCount,backendExeSha256:report.binaryFiles.find(f=>f.name===path.basename(sourceExe))?.sha256,backendDllSha256:report.binaryFiles.find(f=>f.name==='Hive.Backend.dll')?.sha256});
 console.log(JSON.stringify({run,passed:report.passCount,failed:report.failCount,unavailable:report.unavailableCount}));
}
