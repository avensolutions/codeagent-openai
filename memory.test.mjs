import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {MemoryStore} from './memory.mjs';

// Each test gets a new memory folder in a temporary directory, which is removed afterwards.
const withStore=fn=>async()=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'codeagent-memory-'));
 try{await fn(await MemoryStore.init(path.join(tmp,'home')),tmp);}
 finally{await fs.rm(tmp,{recursive:true,force:true});}
};

test('create, view, str_replace, insert, rename and delete a file',withStore(async m=>{
 assert.match(await m.run({command:'create',path:'/memories/notes/plan.md',file_text:'one\ntwo\nthree'}),/created/);
 assert.equal(await fs.readFile(path.join(m.root,'notes','plan.md'),'utf8'),'one\ntwo\nthree');
 assert.match(await m.run({command:'view',path:'/memories/notes/plan.md'}),/ {5}1\tone\n {5}2\ttwo\n {5}3\tthree$/);
 assert.match(await m.run({command:'view',path:'/memories/notes/plan.md',view_range:[2,-1]}),/ {5}2\ttwo\n {5}3\tthree$/);
 assert.match(await m.run({command:'str_replace',path:'/memories/notes/plan.md',old_str:'two',new_str:'2'}),/ {5}2\t2/);
 await m.run({command:'insert',path:'/memories/notes/plan.md',insert_line:0,insert_text:'zero\n'});
 assert.equal(await fs.readFile(path.join(m.root,'notes','plan.md'),'utf8'),'zero\none\n2\nthree');
 await m.run({command:'rename',old_path:'/memories/notes/plan.md',new_path:'/memories/done/plan.md'});
 assert.equal(await fs.readFile(path.join(m.root,'done','plan.md'),'utf8'),'zero\none\n2\nthree');
 assert.match(await m.run({command:'view',path:'/memories'}),/\/memories\/done\/\n.*\/memories\/done\/plan\.md/);
 await m.run({command:'delete',path:'/memories/done'});
 await assert.rejects(fs.stat(path.join(m.root,'done')),{code:'ENOENT'});
}));

test('str_replace needs exactly one occurrence, also across lines',withStore(async m=>{
 await m.run({command:'create',path:'/memories/a.md',file_text:'x\ny\nx'});
 await assert.rejects(m.run({command:'str_replace',path:'/memories/a.md',old_str:'x',new_str:'z'}),/Multiple occurrences .* lines: 1, 3/);
 await assert.rejects(m.run({command:'str_replace',path:'/memories/a.md',old_str:'q',new_str:'z'}),/did not appear verbatim/);
 await m.run({command:'str_replace',path:'/memories/a.md',old_str:'x\ny',new_str:'w'});
 assert.equal(await fs.readFile(path.join(m.root,'a.md'),'utf8'),'w\nx');
}));

test('create refuses an existing file and insert checks the line',withStore(async m=>{
 await m.run({command:'create',path:'/memories/a.md',file_text:'x'});
 await assert.rejects(m.run({command:'create',path:'/memories/a.md',file_text:'y'}),/already exists/);
 await assert.rejects(m.run({command:'insert',path:'/memories/a.md',insert_line:5,insert_text:'y'}),/Invalid `insert_line`/);
 await assert.rejects(m.run({command:'view',path:'/memories/missing.md'}),/does not exist/);
}));

test('paths must stay inside /memories',withStore(async m=>{
 for(const bad of ['/etc/passwd','memories/a.md','/memoriesx/a.md','/memories/../a.md','/memories/x/../../a.md','/memories/..\\a.md'])
  await assert.rejects(m.run({command:'create',path:bad,file_text:'x'}),/must start with \/memories|escape/,bad);
 await assert.rejects(m.run({command:'delete',path:'/memories'}),/itself/);
 await assert.rejects(m.run({command:'rename',old_path:'/memories',new_path:'/memories/x'}),/itself/);
}));

test('rename refuses an existing destination',withStore(async m=>{
 await m.run({command:'create',path:'/memories/a.md',file_text:'a'});
 await m.run({command:'create',path:'/memories/b.md',file_text:'b'});
 await assert.rejects(m.run({command:'rename',old_path:'/memories/a.md',new_path:'/memories/b.md'}),/already exists/);
 assert.equal(await fs.readFile(path.join(m.root,'b.md'),'utf8'),'b');
}));

test('commands name the fields they are missing',withStore(async m=>{
 await assert.rejects(m.run({command:'create',path:'/memories/a.md'}),/create command needs file_text/);
 await assert.rejects(m.run({command:'rename',old_path:'/memories/a.md'}),/rename command needs new_path/);
 await assert.rejects(m.run({command:'format'}),/Unknown memory command/);
}));

test('a symlink inside the folder cannot lead outside it',withStore(async (m,tmp)=>{
 const outside=path.join(tmp,'outside');
 await fs.mkdir(outside);
 await fs.writeFile(path.join(outside,'secret.txt'),'s');
 try{await fs.symlink(outside,path.join(m.root,'link'),'junction');}catch(e){if(['EPERM','EACCES'].includes(e.code))return;throw e;}
 await assert.rejects(m.run({command:'view',path:'/memories/link/secret.txt'}),/escape/);
 await assert.rejects(m.run({command:'create',path:'/memories/link/new.txt',file_text:'x'}),/escape/);
 await assert.rejects(fs.stat(path.join(outside,'new.txt')),{code:'ENOENT'});
}));
