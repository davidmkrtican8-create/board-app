// Continuous tiled boards or legacy A4 PDF from JPEG pages or lossless RGB pages with PNG row prediction.
window.makeBoardPDF = function(pages){
 const enc=new TextEncoder(),chunks=[],offs=[];let len=0;
 const push=u=>{chunks.push(u);len+=u.length},str=s=>push(enc.encode(s));
 str('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
 const obj=(id,fn)=>{offs[id]=len;str(id+' 0 obj\n');fn();str('\nendobj\n')};
 let total=3;
 const ids=pages.map(p=>{const id=total;total+=2+(p.tiles?.length||1);return id});
 obj(1,()=>str('<< /Type /Catalog /Pages 2 0 R >>'));
 obj(2,()=>str('<< /Type /Pages /Kids ['+ids.map(id=>id+' 0 R').join(' ')+'] /Count '+pages.length+' >>'));
 pages.forEach((sheet,i)=>{
  const pid=ids[i],tiles=sheet.tiles||[sheet];
  // Keep the PDF page inside the 200 inch limit without resampling the images.
  const scale=sheet.tiles?Math.min(595/1240,14400/Math.max(sheet.width,sheet.height)):1;
  const pt=n=>(n*scale).toFixed(6);
  const size=sheet.tiles?pt(sheet.width)+' '+pt(sheet.height):'595 842';
  const refs=tiles.map((_,j)=>'/Im'+j+' '+(pid+2+j)+' 0 R').join(' ');
  obj(pid,()=>str('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+size+'] /Resources << /XObject << '+refs+' >> >> /Contents '+(pid+1)+' 0 R >>'));
  const cs=tiles.map((t,j)=>{
   const matrix=sheet.tiles?[pt(t.width),0,0,pt(t.height),pt(t.x),pt(sheet.height-t.y-t.height)].join(' '):'595 0 0 842 0 0';
   return 'q '+matrix+' cm /Im'+j+' Do Q';
  }).join('\n');
  obj(pid+1,()=>str('<< /Length '+cs.length+' >>\nstream\n'+cs+'\nendstream'));
  tiles.forEach((page,j)=>{
  const iid=pid+2+j;
  const jpeg=typeof page==='string'?page:page.jpeg;
  const width=page.width||1240,height=page.height||1754;
  let bytes=page.bytes,filter='/FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns '+width+' >>';
  if(jpeg){
   const bin=atob(jpeg.split(',')[1]);bytes=new Uint8Array(bin.length);
   for(let j=0;j<bin.length;j++)bytes[j]=bin.charCodeAt(j);
   filter='/DCTDecode';
  }
  obj(iid,()=>{str('<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter '+filter+' /Length '+bytes.length+' >>\nstream\n');push(bytes);str('\nendstream')});
 });
 });
 const xref=len;
 str('xref\n0 '+total+'\n0000000000 65535 f \n');
 for(let id=1;id<total;id++)str(String(offs[id]).padStart(10,'0')+' 00000 n \n');
 str('trailer\n<< /Size '+total+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF');
 return new Blob(chunks,{type:'application/pdf'});
};
