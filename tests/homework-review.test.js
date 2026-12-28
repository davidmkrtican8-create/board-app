const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,sid,png}=require('./server-fixture');

test('private review survives photo replacement, rejects stale edits and clears on completion',async t=>{
 const app=fixture(t),auth={'x-admin':'test-only-password'};
 const teacher=async data=>JSON.parse((await app.request('/api/admin/hw?s='+sid,data&&{s:sid,...data},auth)).body);
 const student=async data=>JSON.parse((await app.request('/api/'+sid+'/hw',data)).body).list[0];
 await teacher({t:'add',tasks:[{text:'A'},{text:'B'}]});
 const {id,tasks:[{id:a},{id:b}]}=await student();
 await student({t:'photo',id,src:png});
 await student({t:'submit',id});
 const [h]=await teacher();
 const draft={marks:{[a]:0},scores:{[a]:['0','3'],[b]:['2','']},comment:'private'};
 const save={t:'review-draft',id,...draft,reviewVersion:h.reviewVersion};
 const {reviewVersion}=await teacher(save);
 assert.ok((await teacher(save)).error);
 await teacher({t:'photo-set',id,name:h.photos[0],src:png});
 assert.deepEqual((await teacher())[0].reviewDraft,draft);
 assert.ok(!JSON.stringify(await student()).includes('private'));
 assert.deepEqual((await student()).pts,{});
 await teacher({t:'check',id,reviewVersion,pts:{[a]:0,[b]:2},max:{[a]:3,[b]:2}});
 assert.deepEqual((await student()).pts,{[a]:0,[b]:2});
 assert.ok((await teacher({...save,reviewVersion})).error);
 assert.equal((await teacher())[0].reviewDraft,undefined);
 await teacher({...save,reviewVersion:(await teacher())[0].reviewVersion});
 await teacher({t:'return',id});
 assert.equal((await teacher())[0].reviewDraft,undefined);
 await teacher({...save,reviewVersion:(await teacher())[0].reviewVersion});
 await student({t:'submit',id});
 assert.equal((await teacher())[0].reviewDraft,undefined);
});

test('checked homework copies only chosen tasks and attachments to independent boards',async t=>{
 const app=fixture(t),auth={'x-admin':'test-only-password'};
 const teacher=async data=>JSON.parse((await app.request('/api/admin/hw?s='+sid,data&&{s:sid,...data},auth)).body);
 const student=async data=>JSON.parse((await app.request('/api/'+sid+'/hw',data)).body).list[0];
 await teacher({t:'add',tasks:[{text:'A',ans:'12',img:png},{text:'B',ans:'1'},{text:'C',sol:png,answerOnly:true},{text:'D',ans:'4'}]});
 const {id,tasks:[{id:a},{id:b},{id:c},{id:d}]}=await student();
 await student({t:'answers',id,answers:{[a]:'13',[b]:'1',[d]:'99'}});
 await student({t:'photo',id,src:png});
 await student({t:'submit',id});
 const req={t:'review-board',id,page:''};
 assert.ok((await teacher({...req,reviewVersion:0})).error);
 await teacher({t:'check',id,pts:{[c]:1},max:{[c]:3},marks:{[d]:1}});
 const [h]=await teacher(),original=await student();
 req.reviewVersion=h.reviewVersion;
 assert.ok((await teacher({...req,page:'absent'})).error);
 assert.ok((await teacher({...req,photos:[{name:h.tasks[2].sol}]})).error);
 assert.equal(app.state().pages.length,1);
 const result=await teacher({...req,photos:[{name:h.photos[0],w:4,h:3}]});
 assert.equal(result.count,2);
 const text=p=>Object.values(app.state().strokes[p]).map(k=>k.s).join('\n');
 assert.match(text(result.page),/Задача 1\nA\nОтвет ученика: 13\nПравильный ответ: 12\nЗадача 3\nC/);
 assert.doesNotMatch(text(result.page),/Задача [24]/);
 assert.equal(Object.keys(app.state().images[result.page]).length,2);
 assert.equal((await teacher({...req,page:'p1',task:b})).count,1);
 assert.match(text('p1'),/Задача 2\nB/);
 assert.deepEqual((await teacher())[0],h);
 assert.deepEqual(await student(),original);
});

test('optional handwritten work follows the selected homework heading without changing the source',async t=>{
 const app=fixture(t),auth={'x-admin':'test-only-password'};
 const teacher=async data=>JSON.parse((await app.request('/api/admin/hw?s='+sid,data&&{s:sid,...data},auth)).body);
 const student=async data=>JSON.parse((await app.request('/api/'+sid+'/hw',data)).body).list[0];
 await teacher({t:'add',tasks:[{text:'A'},{text:'B'}]});
 const {id,tasks:[a,b]}=await student();
 const {board}=await student({t:'board',id});
 for(const task of [a,b]){
  const y=app.state().strokes[board]['h'+task.id+'t'].pts[1]+100;
  await app.post({t:'stroke',page:board,stroke:{id:'pen'+task.id,k:'pen',pts:[60,y,98,y+14],w:3,c:task===a?'#ff0000':'#0000ff'}});
 }
 await student({t:'submit',id});
 await teacher({t:'check',id,pts:{[a.id]:0,[b.id]:2},max:{[a.id]:2,[b.id]:2}});
 const [h]=await teacher(),original=JSON.stringify(app.state().strokes[board]);
 const result=await teacher({t:'review-board',id,page:'p1',handwriting:true,reviewVersion:h.reviewVersion});
 assert.equal(result.count,1);
 const pens=Object.values(app.state().strokes.p1).filter(k=>k.k==='pen');
 assert.equal(pens.length,1);assert.equal(pens[0].c,'#ff0000');
 assert.equal(pens[0].pts[3]-pens[0].pts[1],14);
 assert.equal(JSON.stringify(app.state().strokes[board]),original)
});
