'use strict';
// Chrome MediaRecorder emits a live WebM. Overlay a finite Info and Cues
// on read. Cluster bytes stay in the original file, including for old lessons.
const fs=require('node:fs');
const bytes=n=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(n));return b};
const size=n=>{const b=bytes(n);b[0]=1;return b};
const element=(id,...parts)=>{
 const data=Buffer.concat(parts);
 return Buffer.concat([Buffer.from(id,'hex'),size(data.length),data])
};
function vint(b,i,tag=false){
 const n=Math.clz32(b[i])-23;
 if(n>8||i+n>b.length)throw Error('bad WebM');
 let value=b[i]&(tag?255:255>>n);
 for(let j=1;j<n;j++)value=value*256+b[i+j];
 return [value,n]
}
function header(b,i){
 const [id,w]=vint(b,i,true),[length,k]=vint(b,i+w);
 return {id,start:i+w+k,end:i+w+k+length}
}
async function index(path,total){
 const file=await fs.promises.open(path,'r');
 try{
  const buf=Buffer.alloc(512*1024);
  let base=0,n=(await file.read(buf,0,buf.length,0)).bytesRead;
  const h=header(buf,0),seg=header(buf,h.end),info=header(buf,seg.start),tracks=header(buf,info.end);
  if(h.id!==0x1a45dfa3||seg.id!==0x18538067||info.id!==0x1549a966||tracks.id!==0x1654ae6b||tracks.end>n)return;
  const raw=Buffer.from(buf.subarray(info.start,info.end));
  if(!raw.includes(Buffer.from('2ad7b1830f4240','hex'))||!raw.includes('Chrome')||raw.includes(Buffer.from('4489','hex')))return;
  const prefix=Buffer.from(buf.subarray(0,h.end)),tr=Buffer.from(buf.subarray(info.end,tracks.end));
  const offset=tracks.end,points=[];
  let cluster=-1,time=-1,last=0,first=true,count=0;
  for(let pos=offset;pos<total;){
   if(++count>2500000)return;
   if(pos-base+32>n){
    base=pos;n=(await file.read(buf,0,buf.length,pos)).bytesRead;
   }
   const {id,start,end}=header(n===buf.length?buf:buf.subarray(0,n),pos-base);
   if(id===0x1f43b675){if(base+start>total)return;cluster=pos-offset;pos=base+start;first=true;time=-1;continue}
   if(cluster<0||base+end>total)return;
   if(id===0xe7&&end-start<=6)time=buf.readUIntBE(start,end-start);
   else if(id===0xa3&&time>=0&&end-start>=4){
    const t=time+buf.readInt16BE(start+1);
    last=Math.max(last,t+(buf[start]===0x82?60:0));
    if(buf[start]===0x81){
     if(first&&(buf[start+3]&128)){
      if(points.length>=40000)return;
      points.push([t,cluster])
     }
     first=false
    }
   }else return;
   pos=base+end
  }
  if(!points.length||!last||last>8e6)return;
  const duration=Buffer.alloc(8);duration.writeDoubleBE(last);
  const meta=element('1549a966',raw,element('4489',duration));
  const cues=shift=>element('1c53bb6b',...points.map(([t,c])=>element('bb',element('b3',bytes(t)),element('b7',element('f7',Buffer.from([1])),element('f1',bytes(c+shift))))));
  const directory=pos=>element('114d9b74',element('4dbb',element('53ab',Buffer.from('1c53bb6b','hex')),element('53ac',bytes(pos))));
  const seek=directory(directory(0).length+meta.length+tr.length);
  const init=prefix.length+12+seek.length+meta.length+tr.length;
  const shift=seek.length+meta.length+tr.length+cues(0).length;
  const head=Buffer.concat([prefix,Buffer.from('18538067','hex'),size(total-offset+shift),seek,meta,tr,cues(shift)]);
  return {head,offset,duration:last,points:points.map(([t,c])=>[t,head.length+c]),init}
 }finally{await file.close()}
}
module.exports=index;
