const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {fixture,sid,png}=require('./server-fixture');
const source=fs.readFileSync(require.resolve('../admin.html'),'utf8');
const code=source.slice(source.indexOf('function bookRef('),source.indexOf('async function attachReference('));
const {taskRefs,referenceBounds,solutionBounds,pendingReference}=vm.runInNewContext(code+
 ';({taskRefs,referenceBounds,solutionBounds,pendingReference})');
const link=(dest,y)=>({subtype:'Link',dest,rect:[97,y-15,126,y]});
const text=(str,y)=>({str,transform:[1,0,0,1,160,y]});

test('solution and short answer belong to the same analogue, unrelated links are ignored',()=>{
 const refs=taskRefs(['t20-1','s20-1-1','a20-1-1'].map(link));
 assert.equal(refs.sol,'s20-1-1');
 assert.equal(refs.ans,'a20-1-1');
 assert.equal(refs.key,'20.1.1');
 assert.equal(taskRefs(['s20-1','s20-2'].map(link)),null);
 assert.equal(taskRefs([link('a22-note')]),null);
 const rows=[link('t20-1',656),link('t20-1-1',479),link('t20-1-2',302)];
 const bounds=referenceBounds(refs,{x:82,y:489},rows,595,842);
 assert.equal(bounds[1],312);assert.equal(bounds[3],489);
 assert.equal(referenceBounds(refs,{x:82,y:666},rows,595,842),null);
 assert.equal(pendingReference([text('будет добавлен',420)],bounds),true);
 assert.equal(pendingReference([text('будет добавлен',221)],bounds),false);
});
test('direct PDF destination must match the solution heading',()=>{
 const items=[text('Решение. Аналог 15.4.1',670),text('Решение. Задача 15.5',450)];
 const bounds=solutionBounds({key:'15.4.1'},{y:690},items,595,842);
 assert.equal(bounds[1],470);
 assert.equal(solutionBounds({key:'15.4'},{y:690},items,595,842),null);
});
test('review material survives draft and assignment and is absent from student homework',async t=>{
 const app=fixture(t),auth={'x-admin':'test-only-password'};
 const post=async(t,tasks)=>JSON.parse((await app.request('/api/admin/hw',{t,s:sid,tasks},auth)).body);
 const draft=await post('draft',[{text:'Физика',num:22,sol:png},{text:'Математика',num:13,sol:png,answerOnly:true}]);
 await post('add',draft.tasks.map(k=>({text:k.text,num:k.num,solName:k.sol,answerOnly:k.answerOnly})));
 const [h]=JSON.parse((await app.request('/api/admin/hw?s='+sid,undefined,auth)).body);
 assert.equal(h.tasks[0].num,22);
 assert.equal(h.tasks[1].answerOnly,true);
 const student=JSON.parse((await app.request('/api/'+sid+'/hw')).body).list[0];
 for(const [i,task] of h.tasks.entries()){
  assert.ok(task.sol);assert.equal(task.sol,draft.tasks[i].sol);
  assert(!JSON.stringify(student).includes(task.sol));
  assert.equal(student.tasks[i].short,false);
 }
});

test('MathStart previews require teacher access even before submission, never enter public tasks',async t=>{
 const app=fixture(t),auth={'x-admin':'test-only-password'},url='/api/admin/hw?s='+sid;
 const post=async data=>JSON.parse((await app.request(url,{s:sid,...data},auth)).body);
 const draft=await post({t:'draft',tasks:[{img:png,preview:png},{img:png}]});
 await post({t:'add',tasks:draft.tasks.reverse().map(k=>({imgName:k.img}))});
 const [h]=JSON.parse((await app.request(url,undefined,auth)).body);
 const review=url+'&review='+h.id;
 const read=async()=>JSON.parse((await app.request(review,undefined,auth)).body);
 assert.deepEqual(await read(),[{task:h.tasks[1].id,src:png}]);
 const student='/api/'+sid+'/hw';
 await app.request(student,{t:'photo',id:h.id,src:png});
 await app.request(student,{t:'submit',id:h.id});
 assert.deepEqual(await read(),[{task:h.tasks[1].id,src:png}]);
 assert.notEqual((await app.request(review)).status,200);
 assert.equal((await app.request(student)).body.includes('base64'),false);
 assert.equal((await app.request(url,undefined,auth)).body.includes('base64'),false);
});

test('MathStart requires the full analogue number, section and a unique reciprocal cell',async()=>{
 const part=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
 const check=vm.runInNewContext(part('async function destXY','// Отправки')+part('function pendingReference','function referenceBounds')+
  part('const bookNumber =','const answerNumber=')+part('const mathSections=','async function mathPreview')+';mathCell');
 const key='13.1.2',a=link('ans::'+key,700),cell={rect:[56,480,128.86,506],dest:'task::'+key};
 const xyz=(page,x,y)=>[page-1,{name:'XYZ'},x,y];
 const destinations={'task::13.1':xyz(5,72,610),[a.dest]:xyz(30,64,495),[cell.dest]:xyz(17,72,699)};
 const label={str:'№'+key,transform:[1,0,0,1,80,490]};
 const cells=[cell];
 const doc={getOutline:()=>[{title:'С кратким ответом',dest:xyz(1,0,0)},{title:'С развёрнутым ответом',dest:xyz(5,0,0)}],
  getDestination:k=>destinations[k],getPage:p=>({getAnnotations:()=>p===30?cells:[],getViewport:()=>({width:595}),
   getTextContent:()=>({items:p===30?[label]:[text('Аналог '+key,690)]})})};
 assert.equal((await check(doc,17,[a])).key,key);
 assert.equal(await check(doc,17,[a,a]),undefined);
 cells.push(cell);assert.equal(await check(doc,17,[a]),undefined);cells.pop();
 label.str='№13.1';assert.equal(await check(doc,17,[a]),undefined);label.str='№'+key;
 destinations['task::13.1']=xyz(2,72,610);assert.equal(await check(doc,17,[a]),undefined);
});
