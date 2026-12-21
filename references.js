// Общий просмотр материалов на доске и в кабинетах.
window.openReferences = async function(source, index=0) {
  if(document.querySelector('dialog.refs'))return;
  const dialog=document.createElement('dialog');
  dialog.className='refs';
  dialog.setAttribute('aria-label','Справочные материалы');
  dialog.innerHTML=`
    <style>
    dialog.refs{width:min(1100px,96vw);height:92vh;height:92dvh;max-width:100%;max-height:100%;padding:0;border:1px solid var(--bd,#ccc);border-radius:16px;background:var(--panel,#fff);color:var(--tx,#231c35);overflow:hidden;box-sizing:border-box;margin:auto}
    dialog.refs[open]{display:flex;flex-direction:column}
    .refs::backdrop{background:#100d23a6}
    .refs header,.refs footer,.refs section{display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap}
    .refs header,.refs footer{padding:9px}
    .refs header{flex-wrap:nowrap}
    .refs select,.refs button{box-sizing:border-box;height:40px;min-width:40px;padding:0 10px;background:var(--panel,#fff);color:inherit;border:1px solid var(--bd,#ccc);border-radius:10px;font:600 15px system-ui;cursor:pointer;touch-action:manipulation}
    .refs button:enabled:hover,.refs button:focus-visible{border-color:#8961eb;color:var(--ac,#7544da)}
    .refs button:disabled{opacity:.42;cursor:default}
    .refs select{flex:1;min-width:0;width:0;text-overflow:ellipsis}
    .refs section[hidden]{display:none}
    .refs output{font:500 14px system-ui;font-variant-numeric:tabular-nums}
    .refs button:not(.fit){font-size:21px}
    .refs .sheet{flex:1;min-height:0;position:relative;overflow:hidden;background:#ececf3;touch-action:none;user-select:none;-webkit-user-select:none;overscroll-behavior:contain}
    .refs .sheet>*{position:absolute;top:50%;left:50%;max-width:none;max-height:none;pointer-events:none;transform-origin:0 0}
    .refs .sheet canvas{width:auto;height:auto}
    .refs .sheet span{transform:translate(-50%,-50%);width:85%;color:#443b56;text-align:center}
    </style>
    <header><select aria-label="Справочные материалы" disabled><option>Справочные материалы</option></select>
    <button aria-label="Закрыть" title="Закрыть (Esc)" autofocus>×</button></header>
    <div class="sheet"><span role="status">Загрузка…</span></div>
    <footer><section class="nav" hidden><button aria-label="Назад">←</button><output></output><button aria-label="Вперёд">→</button></section>
    <section class="zoom" hidden><button aria-label="Уменьшить">−</button><button class="fit">Вписать</button><button aria-label="Увеличить">+</button></section></footer>`;
  const find=s=>dialog.querySelector(s), select=find('select'), view=find('.sheet');
  const [close,prev,next,minus,fit,plus]=dialog.querySelectorAll('button');
  const pointers=new Map(), abort=new AbortController();
  let items=[],page=1,total=1,job,pdf,serial=0,media,scale=1,x=0,y=0,swipe;
  function paint(){
    if(!media)return;
    const w=media.naturalWidth||media.width,h=media.naturalHeight||media.height;
    const W=view.clientWidth,H=view.clientHeight,k=Math.min(W/w,H/h)*scale;
    const clamp=(p,limit)=>Math.sign(p)*Math.min(Math.abs(p),Math.max(0,limit));
    x=clamp(x,(w*k-W)/2);y=clamp(y,(h*k-H)/2);
    media.style.transform='translate('+(x-w*k/2)+'px,'+(y-h*k/2)+'px) scale('+k+')';
    minus.disabled=scale<=1;plus.disabled=scale>=8;
    view.style.cursor=scale>1?'grab':'default';
  }
  function zoom(z,cx,cy,dx=0,dy=0){
    if(!media)return;
    const b=view.getBoundingClientRect(),rx=cx==null?0:cx-b.left-b.width/2,ry=cy==null?0:cy-b.top-b.height/2;
    z=Math.min(8,Math.max(1,z));
    x=rx+(x-rx)*z/scale+dx;y=ry+(y-ry)*z/scale+dy;
    scale=z;paint();
  }
  const resize=new ResizeObserver(paint);
  resize.observe(view);
  function message(text){
    const s=document.createElement('span');s.role='status';s.textContent=text;view.replaceChildren(s);
  }
  function nav(){
    find('.nav').hidden=items.length<2&&total<2;
    find('output').textContent=(index+1)+' из '+items.length+(total>1?' · стр. '+page+'/'+total:'');
    prev.disabled=!index&&page===1;next.disabled=index===items.length-1&&page===total;
  }
  async function show(i,n=1){
    const token=++serial,file=items[i];
    if(!file)return;
    if(i!==index){job?.destroy();job=pdf=null;total=1}
    index=i;select.selectedIndex=i;page=n;
    pointers.clear();swipe=media=null;scale=1;x=y=0;
    find('.zoom').hidden=true;message('Загрузка…');nav();
    try{
      let node;
      if(file.ext==='pdf'){
        if(!pdf){
          const lib=await import('/pdfjs/pdf.min.mjs?v=round-dots');
          if(token!==serial)return;
          lib.GlobalWorkerOptions.workerSrc='/pdfjs/pdf.worker.min.mjs';
          job=lib.getDocument({url:new URL(file.url,location.href).href});
          const doc=await job.promise;
          if(token!==serial)return;
          pdf=doc;total=doc.numPages;
        }
        page=n<0?total:n;nav();
        const sheet=await pdf.getPage(page);
        if(token!==serial)return;
        const size=sheet.getViewport({scale:1});
        const viewport=sheet.getViewport({scale:Math.min(3200/Math.max(size.width,size.height),Math.sqrt(8000000/(size.width*size.height)))});
        node=document.createElement('canvas');node.width=Math.ceil(viewport.width);node.height=Math.ceil(viewport.height);
        await sheet.render({canvasContext:node.getContext('2d'),viewport}).promise;
        sheet.cleanup();
      }else{
        node=new Image();node.alt=file.name;node.src=file.url;await node.decode();
      }
      if(token!==serial)return;
      media=node;view.replaceChildren(node);find('.zoom').hidden=false;paint();
    }catch{
      if(token!==serial)return;
      if(page<1)page=1;
      nav();message('Не удалось открыть материал. Выберите другой файл или откройте окно заново.');
    }
  }
  function step(d){
    if(d<0?prev.disabled:next.disabled)return;
    if(page+d>=1&&page+d<=total)show(index,page+d);
    else show(index+d,d<0&&items[index-1].ext==='pdf'?-1:1);
  }
  select.onchange=()=>show(select.selectedIndex);
  prev.onclick=()=>step(-1);next.onclick=()=>step(1);
  minus.onclick=()=>zoom(scale/1.35);plus.onclick=()=>zoom(scale*1.35);fit.onclick=()=>zoom(1);
  close.onclick=()=>dialog.close();
  dialog.onclick=e=>{if(e.target===dialog)dialog.close()};
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.target===select||e.altKey||e.ctrlKey||e.metaKey)return;
    if(['ArrowLeft','ArrowRight','+','=','-','0'].includes(e.key)){
      e.preventDefault();
      if(e.key.startsWith('Arrow'))step(e.key==='ArrowRight'?1:-1);
      else zoom(e.key==='0'?1:e.key==='-'?scale/1.35:scale*1.35);
    }
  };
  view.addEventListener('wheel',e=>{
    e.preventDefault();e.stopPropagation();
    const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?view.clientHeight:1);
    zoom(scale*Math.exp(-Math.max(-120,Math.min(120,dy))*.003),e.clientX,e.clientY);
  },{passive:false});
  const point=e=>[e.clientX,e.clientY];
  function gesture(){
    const [a,b=a]=pointers.values();
    return [(a[0]+b[0])/2,(a[1]+b[1])/2,Math.hypot(a[0]-b[0],a[1]-b[1])];
  }
  view.onpointerdown=e=>{
    if(e.button!==0||pointers.size>=2)return;
    view.setPointerCapture(e.pointerId);pointers.set(e.pointerId,point(e));
    swipe=scale===1&&pointers.size===1?point(e):null;
  };
  view.onpointermove=e=>{
    if(!pointers.has(e.pointerId))return;
    const [a,b,d]=gesture();pointers.set(e.pointerId,point(e));
    const [u,v,l]=gesture();zoom(d>1?scale*l/d:scale,a,b,u-a,v-b);
  };
  view.onpointerup=view.onpointercancel=view.onlostpointercapture=e=>{
    if(!pointers.delete(e.pointerId))return;
    if(swipe&&e.type==='pointerup'&&scale===1){
      const dx=e.clientX-swipe[0],dy=e.clientY-swipe[1];
      if(Math.abs(dx)>Math.max(45,1.5*Math.abs(dy)))step(dx<0?1:-1);
    }
    swipe=null;
  };
  dialog.onclose=()=>{serial++;abort.abort();job?.destroy();resize.disconnect();dialog.remove()};
  document.body.append(dialog);dialog.showModal();
  try{
    if(typeof source==='string'){
      const res=await fetch(source,{signal:abort.signal});
      if(!res.ok)throw Error();
      source=await res.json();
    }
    if(!dialog.open)return;
    items=source;
    if(!items.length){message('Пока нет справочных материалов');return}
    select.replaceChildren(...items.map(f=>new Option(f.name)));
    select.disabled=items.length===1;
    show(index);
  }catch{message('Не удалось загрузить список материалов. Проверьте соединение.')}
};
