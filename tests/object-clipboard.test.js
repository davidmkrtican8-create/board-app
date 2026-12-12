const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../board.html'),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
function helpers(){
 let n=0;
 return vm.runInNewContext(section('const clean=o=>','function addObj(')+
  section('function selectionClip(','function pasteObjects(')+
  ';({selectionClip,cloneClip})',{
    newId:()=>'copy'+(++n),outId:()=>'abcdef',room:'room',page:'p1',plotJ:s=>JSON.parse(s.s)
  });
}

test('copy is a snapshot with independent points, pressure, text, rotation and original picture',()=>{
 const {selectionClip,cloneClip}=helpers();
 const ps={
  card:{k:'card',pts:[0,0,180,210],c:'#ffef91',s:'',w:1,z:2},
  t:{k:'text',pts:[10,20],s:'Площадь',c:'#000000',w:23},
  pen:{k:'pen',pts:[0,1,6,7],pr:[.2,.9],w:5,c:'#111111',_bb:[0,1,6,7]},
  line:{k:'line',pts:[15,30,31,43],a:.9,d:1,c:'#222222',w:1.75}
 };
 const pic={src:'/img/original.png',anim:'/img/original.gif',x:10,y:30,w:123.75,h:61.875,z:3};
 const clip=selectionClip(ps,{pic},Object.keys(ps).reverse(),['pic'],[0,0,180,210]);
 ps.t.s='изменено';ps.pen.pts[0]=22;ps.pen.pr[0]=.6;pic.w=1;
 const a=cloneClip(clip,40,-15,10),b=cloneClip(clip,40,-15,10);
 assert.deepEqual(Array.from(a.slice(0,4),d=>d.stroke.k),['card','text','pen','line']);
 assert.equal(a[1].stroke.s,'Площадь');assert.equal(a[1].stroke.w,23);
 assert.deepEqual([...a[2].stroke.pts],[40,-14,46,-8]);assert.equal(a[2].stroke._bb,undefined);
 assert.equal(a[3].stroke.a,.9);assert.equal(a[3].stroke.d,1);
 a[2].stroke.pr[0]=1;a[2].stroke.pts[0]=500;
 assert.equal(b[2].stroke.pr[0],.2);assert.equal(b[2].stroke.pts[0],40);
 assert.equal(new Set([...a,...b].map(o=>o.id)).size,10);
 const g=a[4].img;
 assert.equal(g.src,pic.src);assert.equal(g.anim,pic.anim);
 assert.deepEqual([g.x,g.y,g.w,g.h],[50,15,123.75,61.875]);
 assert(g.z>a[0].stroke.z);
});

test('pasted graph points at the cloned coordinate system',()=>{
 const {selectionClip,cloneClip}=helpers();
 const ps={axes:{k:'axes',pts:[1,2]},plot:{k:'plot',pts:[0,0],s:JSON.stringify({ax:'axes',f:'x',p:{}})}};
 const [axes,plot]=cloneClip(selectionClip(ps,{},['plot'],[],[0,0,100,100]),5,8,1);
 assert.notEqual(axes.id,'axes');assert.equal(JSON.parse(plot.stroke.s).ax,axes.id);
 assert.deepEqual([...axes.stroke.pts],[6,10]);
});
