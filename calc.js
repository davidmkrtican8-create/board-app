// Калькулятор репетитора в стиле калькулятора iPhone: круглые кнопки, оранжевые действия, большой ответ.
// Кнопка «fx» открывает инженерную часть (как iPhone, повёрнутый боком). Под десятичным ответом — точный вид: 5/6, 2√2, √3/2.
// Доска подключает файл по кнопке 🧮: window.uchiCalc() открывает/закрывает окно.
(function(){
'use strict';
if(window.uchiCalc)return;
// ---------- точные числа: дробь из BigInt, иначе обычное число ----------
const B=BigInt,absB=x=>x<0n?-x:x,gcd=(a,b)=>{a=absB(a);b=absB(b);while(b){[a,b]=[b,a%b]}return a};
const Q=(n,d=1n)=>{if(d===0n)throw 'math';if(d<0n){n=-n;d=-d}const g=gcd(n,d)||1n;n/=g;d/=g;return{q:[n,d],f:Number(n)/Number(d)}};
const F=f=>{if(!isFinite(f))throw 'math';return{q:null,f}};
const fixq=v=>v.q&&(absB(v.q[0])>10n**60n||v.q[1]>10n**60n)?F(v.f):v; // слишком длинные дроби — дальше приближённо
const add=(a,b)=>a.q&&b.q?fixq(Q(a.q[0]*b.q[1]+b.q[0]*a.q[1],a.q[1]*b.q[1])):F(a.f+b.f);
const neg=a=>a.q?Q(-a.q[0],a.q[1]):F(-a.f);
const mul=(a,b)=>a.q&&b.q?fixq(Q(a.q[0]*b.q[0],a.q[1]*b.q[1])):F(a.f*b.f);
const inv=a=>{if(a.q){if(a.q[0]===0n)throw 'math';return Q(a.q[1],a.q[0])}if(a.f===0)throw 'math';return F(1/a.f)};
const isInt=v=>v.q?v.q[1]===1n:Number.isInteger(v.f);
const ONE=Q(1n),TEN=Q(10n);
function isqrt(n){if(n<2n)return n;let x=B(Math.floor(Math.sqrt(Number(n))));while(x*x>n)x--;while((x+1n)*(x+1n)<=n)x++;return x}
function sqrtV(a){if(a.f<0)throw 'math';
 if(a.q){const n=isqrt(a.q[0]),d=isqrt(a.q[1]);if(n*n===a.q[0]&&d*d===a.q[1])return Q(n,d)}return F(Math.sqrt(a.f))}
function rootV(n,a){ // ⁿ√a
 if(!isInt(n)||n.f===0)return powV(a,inv(n));
 const k=n.f;if(k<0)return inv(rootV(neg(n),a));
 if(a.q&&k<=64){const r=x=>{const ng=x<0n;const y=absB(x);const g=B(Math.round(Math.pow(Number(y),1/k)));for(const c of[g-1n,g,g+1n])if(c>=0n&&c**B(k)===y)return ng?-c:c;return null};
  if(a.q[0]<0n&&k%2===0)throw 'math';const p=r(a.q[0]),q=r(a.q[1]);if(p!==null&&q!==null)return Q(p,q)}
 if(a.f<0){if(k%2)return F(-Math.pow(-a.f,1/k));throw 'math'}
 return F(Math.pow(a.f,1/k))}
function powV(a,b){
 if(a.q&&b.q&&b.q[1]===1n&&absB(b.q[0])<=4000n){let e=b.q[0],r=ONE;const n=e<0n;if(n)e=-e;
  let x=a;while(e>0n){if(e&1n)r=mul(r,x);e>>=1n;if(e)x=mul(x,x);if(!r.q||!x.q)break}
  if(r.q&&e===0n)return n?inv(r):r}
 if(a.q&&b.q&&b.q[1]!==1n&&b.q[1]<=64n&&a.q[0]>=0n){const r=rootV(Q(b.q[1]),a);if(r.q)return powV(r,Q(b.q[0]))} // 8^(2/3) = 4 — точно
 const x=a.f,y=b.f;
 if(x<0){const d=b.q?b.q[1]:null;if(d&&d%2n===1n){const r=Math.pow(-x,y);return F(b.q[0]%2n===0n?r:-r)}throw 'math'}
 if(x===0&&y<0)throw 'math';
 return F(Math.pow(x,y))}
function fact(a){if(!isInt(a)||a.f<0||a.f>170)throw 'math';let r=1n;for(let i=2n;i<=B(a.f);i++)r*=i;return a.f>60?F(Number(r)):Q(r)}
function comb(n,k,perm){if(!isInt(n)||!isInt(k)||n.f<0||k.f<0||k.f>n.f||n.f>1e6)throw 'math';let r=1n;const N=B(n.f),K=B(k.f);
 for(let i=0n;i<K;i++)r*=N-i;if(!perm)for(let i=2n;i<=K;i++)r/=i;return fixq(Q(r))}
// ---------- состояние ----------
let deg=true,second=false,sci=false,toks=[],shown=false,res=null,ans=Q(0n),err='',hiOp='',hist=[],hp=-1;
try{deg=localStorage.getItem('cqdeg')!=='0';sci=localStorage.getItem('cqsci')==='1'}catch(e){}
const BIN=['+','−','×','÷','^','ʸ√','E','C','P'],POST=['²','³','⁻¹','!','%'],CONST=['π','e','Ans','Rand'];
const isNum=t=>/^[0-9.]$/.test(t),isFn=t=>t.length>1&&t.endsWith('(');
// ---------- разбор и счёт ----------
function evaluate(T){
 const L=[];for(let j=0;j<T.length;){if(isNum(T[j])){let s='';while(j<T.length&&isNum(T[j]))s+=T[j++];L.push('#'+s)}else L.push(T[j++])}
 let p=0;const peek=()=>L[p],take=()=>L[p++];
 const atom=t=>t!==undefined&&(t[0]==='#'||t==='('||CONST.includes(t)||isFn(t));
 const num=s=>{if((s.match(/\./g)||[]).length>1||s==='.')throw 'syn';const [a,b='']=s.split('.');return Q(B((a||'0')+b),10n**B(b.length))};
 const rad=x=>deg?x.f*Math.PI/180:x.f;
 function trig(f,x){
  if(deg&&x.q&&isInt(x)){const a=((Number(x.q[0]%360n)+360)%360); // точные значения «круглых» углов
   const tb={sin:{0:0,30:.5,90:1,150:.5,180:0,210:-.5,270:-1,330:-.5},cos:{0:1,60:.5,90:0,120:-.5,180:-1,240:-.5,270:0,300:.5},tan:{0:0,45:1,135:-1,180:0,225:1,315:-1}};
   if(f==='tan'&&a%180===90)throw 'math';const v=tb[f][a];if(v!==undefined)return v===.5?Q(1n,2n):v===-.5?Q(-1n,2n):Q(B(v))}
  const r=rad(x),v=f==='sin'?Math.sin(r):f==='cos'?Math.cos(r):Math.tan(r);if(f==='tan'&&Math.abs(Math.cos(r))<1e-15)throw 'math';return F(Math.abs(v)<1e-15?0:v)}
 function atrig(f,x){if(f!=='tan'&&Math.abs(x.f)>1)throw 'math';const v=f==='sin'?Math.asin(x.f):f==='cos'?Math.acos(x.f):Math.atan(x.f);
  if(!deg)return F(v);const d=v*180/Math.PI,r=Math.round(d);return Math.abs(d-r)<1e-9?Q(B(r)):F(d)}
 function logv(x,b){if(x.f<=0)throw 'math';
  if(x.q){for(const [n,d,s] of [[x.q[0],x.q[1],1n],[x.q[1],x.q[0],-1n]])if(d===1n){let k=0n,t=1n;while(t<n){t*=B(b);k++}if(t===n)return Q(s*k)}}
  const v=Math.log(x.f)/Math.log(b),r=Math.round(v);return Math.abs(v-r)<1e-12?Q(B(r)):F(v)}
 function fn(f,v){switch(f){
  case 'sin(':case 'cos(':case 'tan(':return trig(f.slice(0,3),v);
  case 'sin⁻¹(':case 'cos⁻¹(':case 'tan⁻¹(':return atrig(f.slice(0,3),v);
  case 'sinh(':return F(Math.sinh(v.f));case 'cosh(':return F(Math.cosh(v.f));case 'tanh(':return F(Math.tanh(v.f));
  case '√(':return sqrtV(v);case '∛(':return rootV(Q(3n),v);
  case 'ln(':if(v.f<=0)throw 'math';return v.q&&v.q[0]===1n&&v.q[1]===1n?Q(0n):F(Math.log(v.f));
  case 'log(':return logv(v,10);case 'log₂(':return logv(v,2);case '|(':return v.f<0?neg(v):v}throw 'syn'}
 function primary(){const t=take();if(t===undefined)throw 'syn';
  if(t[0]==='#')return num(t.slice(1));
  if(t==='π')return F(Math.PI);if(t==='e')return F(Math.E);if(t==='Ans')return ans;if(t==='Rand')return F(Math.random());
  if(t==='('||isFn(t)){const v=expr();if(peek()===')')take();else if(peek()!==undefined)throw 'syn';return t==='('?v:fn(t,v)} // незакрытую скобку в конце закрываем сами
  throw 'syn'}
 function postfix(){let v=primary();
  for(;;){const t=peek();
   if(t==='²')v=powV(v,Q(2n));else if(t==='³')v=powV(v,Q(3n));else if(t==='⁻¹')v=inv(v);else if(t==='!')v=fact(v);else if(t==='%')v=mul(v,Q(1n,100n));else break;take()}
  return v}
 function power(){const v=postfix(),t=peek();
  if(t==='^'){take();return powV(v,unary())}
  if(t==='ʸ√'){take();return rootV(unary(),v)} // x ʸ√ y — корень степени y из x (как на iPhone)
  if(t==='E'){take();return mul(v,powV(TEN,unary()))}
  return v}
 function unary(){const t=peek();if(t==='−'||t==='+'){take();const v=unary();return t==='−'?neg(v):v}return power()}
 function perm(){let v=unary();while(peek()==='C'||peek()==='P'){const k=take();v=comb(v,unary(),k==='P')}return v}
 function term(){let v=perm();
  for(;;){const t=peek();
   if(t==='×'){take();v=mul(v,perm())}else if(t==='÷'){take();v=mul(v,inv(perm()))}
   else if(atom(t))v=mul(v,perm()); // 2π, 3√2, 2(1+3) — умножение без знака
   else break}
  return v}
 function expr(){let v=term();
  while(peek()==='+'||peek()==='−'){const k=take();let w=term();if(L[p-1]==='%')w=mul(v,w); // 50 + 10% = 55, как на iPhone
   v=k==='+'?add(v,w):add(v,neg(w))}
  return v}
 if(!L.length)throw 'syn';const v=expr();if(p<L.length)throw 'syn';return v;
}
// ---------- показ ----------
function ratApprox(x,maxD){let h0=0,h1=1,k0=1,k1=0,y=x;
 for(let i=0;i<30;i++){const a=Math.floor(y),h2=a*h1+h0,k2=a*k1+k0;if(k2>maxD)break;h0=h1;h1=h2;k0=k1;k1=k2;
  if(Math.abs(x-h1/k1)<=1e-12*Math.max(1,Math.abs(x)))return[h1,k1];y=1/(y-a);if(!isFinite(y))break}return null}
function exact(v){ // точный вид (a√b)/c или null
 if(v.q){const [n,d]=v.q;if(d===1n||d>10n**12n||absB(n)>10n**15n)return null;return{neg:n<0n,a:absB(n),b:1n,c:d}}
 const x=v.f;if(!isFinite(x)||x===0||Math.abs(x)>1e12)return null;
 const r=ratApprox(Math.abs(x),2000);if(r)return r[1]===1?null:{neg:x<0,a:B(r[0]),b:1n,c:B(r[1])};
 const s=ratApprox(x*x,10000);if(!s)return null;
 let n=B(s[0])*B(s[1]),c=B(s[1]),a=1n;if(n>10n**9n)return null;
 for(let f=2n;f*f<=n;f++)while(n%(f*f)===0n){n/=f*f;a*=f}
 const g=gcd(a,c);a/=g;c/=g;return{neg:x<0,a,b:n,c}}
function exactShow(v){const e=exact(v);if(!e)return null;if(e.b===1n){let c=e.c;while(c%2n===0n)c/=2n;while(c%5n===0n)c/=5n;if(c===1n)return null} // 0,3 или 2,5 — десятичная и так точная
 return e}
function exactHtml(e){const top=(e.a===1n&&e.b!==1n?'':String(e.a))+(e.b!==1n?'√<span class="cq-sq">'+e.b+'</span>':'');
 return(e.neg?'−':'')+(e.c===1n?top:'<span class="cq-fr"><span>'+top+'</span><span>'+e.c+'</span></span>')}
const grp=s=>s.replace(/\B(?=(\d{3})+(?!\d))/g,' '); // 1 234 567
function dec(v){
 if(v.q&&v.q[1]===1n&&absB(v.q[0])<10n**15n)return(v.q[0]<0n?'−':'')+grp(String(absB(v.q[0])));
 const x=v.f;if(x===0)return'0';const ax=Math.abs(x),sg=x<0?'−':'';
 if(ax>=1e15||ax<1e-9){const [m,e]=ax.toExponential(8).split('e');return sg+m.replace(/\.?0+$/,'').replace('.',',')+'·10<sup>'+e.replace('+','').replace('-','−')+'</sup>'}
 let s=String(+ax.toPrecision(10));if(/e/.test(s))s=ax.toFixed(12).replace(/\.?0+$/,'');const [i,f]=s.split('.');return sg+grp(i)+(f?','+f:'')}
const LBL={'.':',','C':' C ','P':' P ','|(':'abs('};
function exprHtml(T){let h='';for(const t of T)h+=LBL[t]!==undefined?LBL[t]:t;return h.replace(/(\d{4,})/g,m=>grp(m))}
// ---------- окно ----------
const css=`#cq{position:fixed;z-index:3000;right:24px;top:64px;background:#000;border-radius:28px;box-shadow:0 14px 44px rgba(0,0,0,.45);padding:6px 14px 16px;font-family:-apple-system,"SF Pro Display","Helvetica Neue",system-ui,sans-serif;color:#fff;user-select:none;-webkit-user-select:none;touch-action:none;outline:none}
#cq[hidden]{display:none}
#cq .cq-bar{display:flex;align-items:center;justify-content:space-between;height:22px;cursor:move}
#cq .cq-grip{width:38px;height:5px;border-radius:3px;background:#3a3a3c}
#cq .cq-x,#cq .cq-dg{background:none;border:0;color:#8e8e93;font-family:inherit;font-size:13px;cursor:pointer;padding:2px 4px;min-width:60px;text-align:left}
#cq .cq-x{font-size:17px;text-align:right}
#cq .cq-disp{padding:4px 6px 10px;text-align:right;cursor:move}
#cq .cq-ex{color:#8e8e93;font-size:22px;min-height:28px;white-space:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
#cq .cq-ex::-webkit-scrollbar,#cq .cq-big::-webkit-scrollbar{display:none}
#cq .cq-big{font-size:60px;font-weight:300;line-height:1.15;white-space:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;letter-spacing:-1px;max-width:100%}
#cq .cq-big.err{font-size:28px;color:#ff6961;line-height:2.45}
#cq .cq-ext{color:#8e8e93;font-size:24px;min-height:28px;display:flex;justify-content:flex-end;align-items:center}
#cq .cq-fr{display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;margin:0 3px;font-size:.8em;line-height:1.1}
#cq .cq-fr>span:first-child{border-bottom:1.5px solid currentColor}#cq .cq-fr>span{padding:0 3px}
#cq .cq-sq{border-top:1.5px solid currentColor;padding:0 1px}
#cq sup{font-size:.55em}
#cq .cq-body{display:flex;gap:12px;align-items:flex-end}
#cq .cq-sci{display:grid;grid-template-columns:repeat(6,54px);gap:9px 8px;padding-bottom:4px}
#cq .cq-sci[hidden]{display:none}
#cq .cq-bas{display:grid;grid-template-columns:repeat(4,64px);gap:11px}
#cq button.k{border:0;border-radius:50%;width:64px;height:64px;background:#333;color:#fff;font-family:inherit;font-size:28px;font-weight:400;cursor:pointer;padding:0;display:flex;align-items:center;justify-content:center;transition:filter .12s,background .2s,color .2s;-webkit-tap-highlight-color:transparent}
#cq button.k:active{filter:brightness(1.5)}
#cq button.k.g{background:#a5a5a5;color:#000;font-size:24px;font-weight:500}
#cq button.k.o{background:#ff9f0a;font-size:32px}#cq button.k.o.on{background:#fff;color:#ff9f0a}
#cq .cq-sci button.k{width:54px;height:42px;border-radius:21px;background:#1c1c1e;font-size:16px}
#cq .cq-sci button.k.on{background:#636366}
#cq button.k.fx{font-size:20px;font-style:italic}`;
// [надпись, действие, класс, надпись при 2nd, действие при 2nd]
const SCI=[['(','('],[')',')'],['nCr','C','','nPr','P'],['|x|','|('],['Ans','Ans'],['⌫','del'],
 ['2nd','2nd'],['x²','²'],['x³','³'],['xʸ','^'],['eˣ','ex','','2ˣ','2x'],['10ˣ','10x'],
 ['¹⁄ₓ','⁻¹'],['²√x','√('],['³√x','∛('],['ʸ√x','ʸ√'],['ln','ln(','','log₂','log₂('],['log₁₀','log('],
 ['x!','!'],['sin','sin(','','sin⁻¹','sin⁻¹('],['cos','cos(','','cos⁻¹','cos⁻¹('],['tan','tan(','','tan⁻¹','tan⁻¹('],['e','e'],['EE','E'],
 ['DEG','drg'],['sinh','sinh('],['cosh','cosh('],['tanh','tanh('],['π','π'],['Rand','Rand']];
const BAS=[['AC','ac','g'],['⁺∕₋','pm','g'],['%','%','g'],['÷','÷','o'],['7','7'],['8','8'],['9','9'],['×','×','o'],
 ['4','4'],['5','5'],['6','6'],['−','−','o'],['1','1'],['2','2'],['3','3'],['+','+','o'],['fx','sci','fx'],['0','0'],[',','.'],['=','eq','o']];
let el=null;
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
const btn=([l,a,c='',sl,sa])=>'<button class="k '+c+'" data-a="'+esc(a)+'" data-l="'+esc(l)+'"'+(sl?' data-sl="'+esc(sl)+'" data-sa="'+esc(sa)+'"':'')+'>'+l+'</button>';
function build(){
 if(!document.getElementById('cqcss')){const st=document.createElement('style');st.id='cqcss';st.textContent=css;document.head.appendChild(st)}
 el=document.createElement('div');el.id='cq';el.tabIndex=0;
 el.innerHTML='<div class="cq-bar"><button class="cq-dg" title="Градусы / радианы"></button><div class="cq-grip"></div><button class="cq-x" title="Закрыть">✕</button></div>'+
  '<div class="cq-disp"><div class="cq-ex"></div><div class="cq-big">0</div><div class="cq-ext"></div></div>'+
  '<div class="cq-body"><div class="cq-sci">'+SCI.map(btn).join('')+'</div><div class="cq-bas">'+BAS.map(btn).join('')+'</div></div>';
 document.body.appendChild(el);
 try{const p=JSON.parse(localStorage.getItem('cqpos')||'null');if(p){el.style.left=Math.min(Math.max(0,p[0]),innerWidth-160)+'px';el.style.top=Math.min(Math.max(0,p[1]),innerHeight-80)+'px';el.style.right='auto'}}catch(e){}
 el.querySelector('.cq-x').onclick=()=>toggle(false);
 el.querySelector('.cq-dg').onclick=()=>press('drg');
 el.addEventListener('pointerdown',e=>{e.stopPropagation();const b=e.target.closest('button.k');
  if(b){e.preventDefault();el.focus({preventScroll:true});press(second&&b.dataset.sa?b.dataset.sa:b.dataset.a);return}
  if(e.target.closest('.cq-x,.cq-dg'))return;
  el.focus({preventScroll:true});
  if(e.target.closest('.cq-bar,.cq-disp')){ // тянуть окно за верх или за экран
   const r=el.getBoundingClientRect(),dx=e.clientX-r.left,dy=e.clientY-r.top,t=e.target;try{t.setPointerCapture(e.pointerId)}catch(_){}
   const mv=ev=>{el.style.left=Math.min(Math.max(0,ev.clientX-dx),innerWidth-100)+'px';el.style.top=Math.min(Math.max(0,ev.clientY-dy),innerHeight-60)+'px';el.style.right='auto'};
   const up=()=>{t.removeEventListener('pointermove',mv);t.removeEventListener('pointerup',up);t.removeEventListener('pointercancel',up);try{localStorage.setItem('cqpos',JSON.stringify([parseInt(el.style.left)||0,parseInt(el.style.top)||0]))}catch(_){}};
   t.addEventListener('pointermove',mv);t.addEventListener('pointerup',up);t.addEventListener('pointercancel',up)}});
 ['pointermove','pointerup','wheel','touchstart','touchmove','click','dblclick','contextmenu'].forEach(t=>el.addEventListener(t,e=>e.stopPropagation(),{passive:true}));
 el.addEventListener('keydown',key);
 draw();
}
let escT=0;
function key(e){e.stopPropagation();if(e.metaKey||e.ctrlKey)return;
 const k=e.key,m={'Enter':'eq','=':'eq','Backspace':'del','Delete':'ac','*':'×','/':'÷',':':'÷','-':'−','^':'^','p':'π','з':'π','!':'!','%':'%','s':'sin(','c':'cos(','t':'tan(','l':'ln(','r':'√(','e':'e',',':'.','ArrowUp':'up','ArrowDown':'down'};
 if(k==='Escape'){const t=Date.now();if(t-escT<600)toggle(false);else press('clr');escT=t;e.preventDefault();return}
 const a=/^[0-9.+()]$/.test(k)?k:m[k];if(!a)return;e.preventDefault();press(a)}
// ---------- нажатия ----------
const OPS=[...BIN,...POST];
function press(a){
 if(a!=='2nd')second=false;err='';
 switch(a){
  case '2nd':second=!second;break;
  case 'sci':sci=!sci;try{localStorage.setItem('cqsci',sci?'1':'0')}catch(e){}break;
  case 'drg':deg=!deg;try{localStorage.setItem('cqdeg',deg?'1':'0')}catch(e){}if(shown)calc();break;
  case 'ac':if(toks.length&&!shown){toks.pop();hiOp=''}else{toks=[];shown=false;res=null;hiOp=''}break; // «⌫», пока набираем; «AC» — сбросить всё
  case 'clr':toks=[];shown=false;res=null;hiOp='';break;
  case 'del':if(shown)shown=false;else toks.pop();hiOp='';break;
  case 'eq':calc();hiOp='';break;
  case 'up':case 'down':if(!hist.length)break;hp=Math.max(0,Math.min(hist.length-1,hp+(a==='up'?-1:1)));toks=hist[hp].slice();shown=false;break;
  case 'pm':pm();break;
  case 'ex':ins('e');ins('^');break;case '2x':ins('2');ins('^');break;case '10x':ins('1');ins('0');ins('^');break;
  default:ins(a)}
 draw()}
function ins(a){
 if(shown){shown=false;toks=OPS.includes(a)?['Ans']:[]} // после «=»: знак — продолжаем с ответом, иначе новый пример
 const last=toks[toks.length-1];
 if(BIN.includes(a)&&a!=='−'&&BIN.includes(last))toks.pop(); // два знака подряд — меняем знак
 toks.push(a);hiOp=['+','−','×','÷'].includes(a)?a:''}
function pm(){ // ⁺∕₋ — сменить знак последнего числа
 if(shown){toks=['−','(','Ans',')'];shown=false;calc();return}
 let i=toks.length;while(i>0&&(isNum(toks[i-1])||CONST.includes(toks[i-1])))i--;
 if(i===toks.length){toks.push('−');return}
 const pr=toks[i-1];
 if(pr==='−'&&(i===1||BIN.includes(toks[i-2])||toks[i-2]==='('||isFn(toks[i-2])))toks.splice(i-1,1); // уже отрицательное — убираем минус
 else if(pr==='+'||pr==='−')toks[i-1]=pr==='+'?'−':'+';
 else toks.splice(i,0,'−')}
function calc(){err='';if(!toks.length){shown=false;return}
 try{res=evaluate(toks);ans=res;shown=true;
  if(!hist.length||hist[hist.length-1].join('')!==toks.join(''))hist.push(toks.slice());if(hist.length>40)hist.shift();hp=hist.length}
 catch(x){err=x==='math'?'Ошибка: так нельзя':'Ошибка в записи';res=null;shown=false}}
function draw(){if(!el)return;
 el.querySelector('.cq-sci').hidden=!sci;
 el.querySelectorAll('button.k').forEach(b=>{const a=b.dataset.a;if(b.dataset.sl)b.innerHTML=second?b.dataset.sl:b.dataset.l;
  if(a==='2nd')b.classList.toggle('on',second);if(a==='sci')b.style.background=sci?'#636366':'';
  if(b.classList.contains('o'))b.classList.toggle('on',!!hiOp&&a===hiOp&&!shown);
  if(a==='ac')b.textContent=toks.length&&!shown?'⌫':'AC';if(a==='drg')b.textContent=deg?'DEG':'RAD'});
 el.querySelector('.cq-dg').textContent=deg?'градусы':'радианы';
 const ex=el.querySelector('.cq-ex'),big=el.querySelector('.cq-big'),xt=el.querySelector('.cq-ext');
 big.classList.toggle('err',!!err);
 if(err){ex.innerHTML=exprHtml(toks);big.textContent=err;xt.innerHTML=''}
 else if(shown&&res){ex.innerHTML=exprHtml(toks);big.innerHTML=dec(res);const e=exactShow(res);xt.innerHTML=e?'= '+exactHtml(e):''}
 else{ // набираем: пример — крупно, прикидка ответа — серым сверху
  let pv='';try{const lt=toks[toks.length-1];if(lt&&!BIN.includes(lt)&&lt!=='('&&!isFn(lt)){pv='= '+dec(evaluate(toks))}}catch(e){}
  ex.innerHTML=pv;big.innerHTML=toks.length?exprHtml(toks):'0';xt.innerHTML=''}
 // длинное — мельче, как на iPhone
 big.style.fontSize='';if(!err){let fs=60;while(big.scrollWidth>big.clientWidth+1&&fs>26){fs-=4;big.style.fontSize=fs+'px'}big.scrollLeft=big.scrollWidth}
 ex.scrollLeft=ex.scrollWidth;
 const r=el.getBoundingClientRect();if(r.left<4||r.right>innerWidth-4){el.style.right='auto';el.style.left=Math.max(4,Math.min(r.left,innerWidth-r.width-4))+'px'}} // раскрыли «fx» — окно не уходит за край экрана
function toggle(on){if(on===undefined)on=!el||el.hidden;if(!el){if(!on)return;build()}el.hidden=!on;if(on)setTimeout(()=>{el.focus({preventScroll:true});draw()},0);
 if(window.uchiCalcState)window.uchiCalcState(on)}
window.uchiCalc=toggle;
window.uchiCalcTest=T=>{toks=T.slice();calc();if(err)return err;const e=exactShow(res);return dec(res)+(e?' | '+exactHtml(e):'')}; // для проверки
})();
