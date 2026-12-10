// A4 PDF from JPEG pages or lossless RGB pages with PNG row prediction.
window.makeBoardPDF = function(pages){
 const enc=new TextEncoder(),chunks=[],offs=[];let len=0;
 const push=u=>{chunks.push(u);len+=u.length},str=s=>push(enc.encode(s));
 str('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
 const obj=(id,fn)=>{offs[id]=len;str(id+' 0 obj\n');fn();str('\nendobj\n')};
 const N=pages.length;
 obj(1,()=>str('<< /Type /Catalog /Pages 2 0 R >>'));
 obj(2,()=>str('<< /Type /Pages /Kids ['+pages.map((_,i)=>(3+3*i)+' 0 R').join(' ')+'] /Count '+N+' >>'));
 pages.forEach((page,i)=>{
  const pid=3+3*i,cid=4+3*i,iid=5+3*i;
  const jpeg=typeof page==='string'?page:page.jpeg;
  const width=page.width||1240,height=page.height||1754;
  let bytes=page.bytes,filter='/FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns '+width+' >>';
  if(jpeg){
   const bin=atob(jpeg.split(',')[1]);bytes=new Uint8Array(bin.length);
   for(let j=0;j<bin.length;j++)bytes[j]=bin.charCodeAt(j);
   filter='/DCTDecode';
  }
  obj(pid,()=>str('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 '+iid+' 0 R >> >> /Contents '+cid+' 0 R >>'));
  const cs='q 595 0 0 842 0 0 cm /Im0 Do Q';
  obj(cid,()=>str('<< /Length '+cs.length+' >>\nstream\n'+cs+'\nendstream'));
  obj(iid,()=>{str('<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter '+filter+' /Length '+bytes.length+' >>\nstream\n');push(bytes);str('\nendstream')});
 });
 const xref=len,total=3*N+3;
 str('xref\n0 '+total+'\n0000000000 65535 f \n');
 for(let id=1;id<total;id++)str(String(offs[id]).padStart(10,'0')+' 00000 n \n');
 str('trailer\n<< /Size '+total+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF');
 return new Blob(chunks,{type:'application/pdf'});
};
