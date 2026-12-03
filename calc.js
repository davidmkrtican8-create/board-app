// Инженерный калькулятор для репетитора (по образцу Casio fx-82ES PLUS): ввод «как в учебнике» —
// дроби, корни, степени, логарифм по основанию; ответ точный (дробь, a√b) или десятичный — кнопка S⇔D.
// Подключается доской по кнопке 🧮: window.uchiCalc() открывает/закрывает окно.
(function(){
'use strict';
if(window.uchiCalc)return;
// ---------- точные числа: дробь из BigInt, иначе обычное число ----------
const B=BigInt,absB=x=>x<0n?-x:x,gcd=(a,b)=>{a=absB(a);b=absB(b);while(b){[a,b]=[b,a%b]}return a};
const Q=(n,d=1n)=>{if(d===0n)throw 'math';if(d<0n){n=-n;d=-d}const g=gcd(n,d)||1n;return{q:[n/g,d/g],f:Number(n/g)/Number(d/g)}};
const F=f=>{if(!isFinite(f))throw 'math';return{q:null,f}};
const big=v=>v.q&&(absB(v.q[0])>10n**60n||v.q[1]>10n**60n);
const fixq=v=>big(v)?F(v.f):v; // слишком длинные дроби — дальше считаем приближённо
const add=(a,b)=>a.q&&b.q?fixq(Q(a.q[0]*b.q[1]+b.q[0]*a.q[1],a.q[1]*b.q[1])):F(a.f+b.f);
const neg=a=>a.q?Q(-a.q[0],a.q[1]):F(-a.f);
const mul=(a,b)=>a.q&&b.q?fixq(Q(a.q[0]*b.q[0],a.q[1]*b.q[1])):F(a.f*b.f);
const inv=a=>{if(a.q){if(a.q[0]===0n)throw 'math';return Q(a.q[1],a.q[0])}if(a.f===0)throw 'math';return F(1/a.f)};
const isInt=v=>v.q?v.q[1]===1n:Number.isInteger(v.f);
function isqrt(n){if(n<2n)return n;let x=B(Math.floor(Math.sqrt(Number(n))));while(x*x>n)x--;while((x+1n)*(x+1n)<=n)x++;return x}
function powV(a,b){
 if(a.q&&b.q&&b.q[1]===1n&&absB(b.q[0])<=4000n){let e=b.q[0],r=Q(1n);const n=e<0n;if(n)e=-e;
  let x=a;while(e>0n){if(e&1n)r=mul(r,x);e>>=1n;if(e)x=mul(x,x);if(!r.q)break}
  if(r.q)return n?inv(r):r} // дробь стала слишком длинной — считаем приближённо
 if(a.q&&b.q&&b.q[1]===2n&&a.q[0]>=0n){const s=sqrtV(a);return powV(s,Q(b.q[0]))} // 4^(3/2) — точно
 let x=a.f,y=b.f;
 if(x<0){const d=b.q?b.q[1]:null;if(d&&d%2n===1n){const r=Math.pow(-x,y);return F(b.q[0]%2n===0n?r:-r)}throw 'math'} // корень нечётной степени из отрицательного
 return F(Math.pow(x,y));
}
function sqrtV(a){if(a.f<0)throw 'math';
 if(a.q){const n=isqrt(a.q[0]),d=isqrt(a.q[1]);if(n*n===a.q[0]&&d*d===a.q[1])return Q(n,d)}
 return F(Math.sqrt(a.f))}
function rootV(n,a){ // ⁿ√a
 if(!isInt(n)||n.f===0)return powV(a,inv(n));
 const k=Number(n.f);if(a.q&&k>0&&k<=64){const r=x=>{const neg=x<0n;let y=absB(x);let g=B(Math.round(Math.pow(Number(y),1/k)));for(const c of[g-1n,g,g+1n])if(c>=0n&&c**B(k)===y)return neg?-c:c;return null};
  if(a.q[0]<0n&&k%2===0)throw 'math';const p=r(a.q[0]),q=r(a.q[1]);if(p!==null&&q!==null)return Q(p,q)}
 if(a.f<0){if(k%2)return F(-Math.pow(-a.f,1/k));throw 'math'}
 return F(Math.pow(a.f,1/k))}
function fact(a){if(!isInt(a)||a.f<0||a.f>170)throw 'math';let r=1n;for(let i=2n;i<=B(a.f);i++)r*=i;return a.f>60?F(Number(r)):Q(r)}
function comb(n,k,perm){if(!isInt(n)||!isInt(k)||n.f<0||k.f<0||k.f>n.f||n.f>1e6)throw 'math';let r=1n;const N=B(n.f),K=B(k.f);
 for(let i=0n;i<K;i++)r*=N-i;if(!perm){for(let i=2n;i<=K;i++)r/=i}return fixq(Q(r))}
// ---------- состояние ----------
let deg=true,shift=false,root=[],cur={s:root,i:0},res=null,resDec=false,shown=false,ans=Q(0n),err='',hist=[],hp=-1;
const SLOTS={frac:['a','b'],sqrt:['a'],pow:['a'],root:['n','a'],logb:['n','a'],abs:['a'],x10:['a']};
const T=(t,o={})=>{const x={t};SLOTS[t].forEach(k=>x[k]=o[k]||[]);return x};
const C=v=>({t:'c',v});
const slotsOf=it=>SLOTS[it.t]?SLOTS[it.t].map(k=>it[k]):null;
function parentOf(s,seq=root){for(let j=0;j<seq.length;j++){const sl=slotsOf(seq[j]);if(!sl)continue;
 for(let k=0;k<sl.length;k++){if(sl[k]===s)return{seq,j,k,sl};const r=parentOf(s,sl[k]);if(r)return r}}return null}
function right(){const{s,i}=cur;
 if(i<s.length){const sl=slotsOf(s[i]);cur=sl?{s:sl[0],i:0}:{s,i:i+1};return}
 const p=parentOf(s);if(!p)return;cur=p.k<p.sl.length-1?{s:p.sl[p.k+1],i:0}:{s:p.seq,i:p.j+1}}
function left(){const{s,i}=cur;
 if(i>0){const sl=slotsOf(s[i-1]);cur=sl?{s:sl[sl.length-1],i:sl[sl.length-1].length}:{s,i:i-1};return}
 const p=parentOf(s);if(!p)return;cur=p.k>0?{s:p.sl[p.k-1],i:p.sl[p.k-1].length}:{s:p.seq,i:p.j}}
function vert(up){const p=parentOf(cur.s);if(!p||p.sl.length<2)return;const k=up?0:p.sl.length-1;if(k!==p.k)cur={s:p.sl[k],i:p.sl[k].length}}
const emptyT=it=>slotsOf(it).every(x=>!x.length);
function del(){const{s,i}=cur;
 if(i>0){const it=s[i-1];if(!slotsOf(it)||emptyT(it)){s.splice(i-1,1);cur.i--}else left();return}
 const p=parentOf(s);if(!p)return;const it=p.seq[p.j];
 if(emptyT(it)){p.seq.splice(p.j,1);cur={s:p.seq,i:p.j}}
 else{ // корень/дробь с содержимым: снимаем шаблон, содержимое остаётся
  const flat=[].concat(...slotsOf(it));p.seq.splice(p.j,1,...flat);cur={s:p.seq,i:p.j}}}
function ins(it){cur.s.splice(cur.i,0,it);const sl=slotsOf(it);
 if(sl&&!(it.t==='pow'&&it.a.length))cur={s:sl[0],i:0};else cur.i++}
// ---------- разбор и счёт ----------
const FN={'sin(':1,'cos(':1,'tan(':1,'sin⁻¹(':1,'cos⁻¹(':1,'tan⁻¹(':1,'log(':1,'ln(':1,'Abs(':1};
const isNumCh=v=>/^[0-9.]$/.test(v);
function evalSeq(seq){
 let p=0;const toks=[];
 for(let j=0;j<seq.length;){const it=seq[j];
  if(it.t==='c'&&isNumCh(it.v)){let s='';while(j<seq.length&&seq[j].t==='c'&&isNumCh(seq[j].v))s+=seq[j++].v;toks.push({k:'num',v:s});continue}
  toks.push(it.t==='c'?{k:it.v}:{k:'tpl',it});j++}
 const peek=()=>toks[p],take=()=>toks[p++];
 const startsAtom=t=>t&&(t.k==='num'||t.k==='('||t.k==='π'||t.k==='e'||t.k==='Ans'||FN[t.k]||(t.k==='tpl'&&t.it.t!=='pow'&&t.it.t!=='x10'));
 function num(s){if((s.match(/\./g)||[]).length>1||s==='.')throw 'syn';const [a,b='']=s.split('.');return Q(B((a||'0')+b),10n**B(b.length))}
 function trig(f,x){const r=deg?x.f*Math.PI/180:x.f;
  if(deg&&x.q&&isInt(x)){ // точные значения для «круглых» углов в градусах
   const a=((Number(x.q[0]%360n)+360)%360);
   if(f==='sin'&&a%180===0||f==='cos'&&a%180===90||f==='tan'&&a%180===0)return Q(0n);
   if(f==='sin'&&a%90===0)return Q(a===90?1n:-1n);if(f==='cos'&&a%180===0)return Q(a===0?1n:-1n);
   if(f==='sin'&&(a===30||a===150))return Q(1n,2n);if(f==='sin'&&(a===210||a===330))return Q(-1n,2n);
   if(f==='cos'&&(a===60||a===300))return Q(1n,2n);if(f==='cos'&&(a===120||a===240))return Q(-1n,2n);
   if(f==='tan'&&(a===45||a===225))return Q(1n);if(f==='tan'&&(a===135||a===315))return Q(-1n);
   if(f==='tan'&&a%180===90)throw 'math'}
  const v=f==='sin'?Math.sin(r):f==='cos'?Math.cos(r):Math.tan(r);
  if(f==='tan'&&Math.abs(Math.cos(r))<1e-15)throw 'math';return F(Math.abs(v)<1e-15?0:v)}
 function atrig(f,x){if(f!=='tan'&&Math.abs(x.f)>1)throw 'math';const v=f==='sin'?Math.asin(x.f):f==='cos'?Math.acos(x.f):Math.atan(x.f);
  if(!deg)return F(v);const d=v*180/Math.PI,r=Math.round(d);return Math.abs(d-r)<1e-9?Q(B(r)):F(d)}
 function logv(x,base){if(x.f<=0||base&&(base.f<=0||base.f===1))throw 'math';
  if(x.q&&base&&base.q&&isInt(base)&&x.q[0]>0n){ // log₂8 = 3, log₂(1/4) = −2 — точно
   const bb=base.q[0];for(const [n,d,s] of [[x.q[0],x.q[1],1n],[x.q[1],x.q[0],-1n]])if(d===1n&&bb>1n){let k=0n,t=1n;while(t<n){t*=bb;k++}if(t===n)return Q(s*k)}}
  const v=Math.log(x.f)/(base?Math.log(base.f):Math.LN10),r=Math.round(v);return Math.abs(v-r)<1e-12?Q(B(r)):F(v)}
 function tpl(it){const E=s=>{if(!s.length)throw 'syn';return evalSeq(s)};
  switch(it.t){case 'frac':return mul(E(it.a),inv(E(it.b)));case 'sqrt':return sqrtV(E(it.a));case 'root':return rootV(E(it.n),E(it.a));
   case 'logb':return logv(E(it.a),E(it.n));case 'abs':{const v=E(it.a);return v.f<0?neg(v):v}}throw 'syn'}
 function primary(){const t=take();if(!t)throw 'syn';
  if(t.k==='num')return num(t.v);if(t.k==='π')return F(Math.PI);if(t.k==='e')return F(Math.E);if(t.k==='Ans')return ans;
  if(t.k==='tpl')return tpl(t.it);
  if(t.k==='('||FN[t.k]){const v=expr();if(peek()&&peek().k===')')take();else if(peek())throw 'syn'; // незакрытая скобка в конце — можно
   if(t.k==='(')return v;const f=t.k.slice(0,-1);
   if(f==='sin'||f==='cos'||f==='tan')return trig(f,v);if(f.endsWith('⁻¹'))return atrig(f.slice(0,3),v);
   if(f==='log')return logv(v,null);if(f==='ln'){if(v.f<=0)throw 'math';return v.q&&v.q[0]===1n&&v.q[1]===1n?Q(0n):F(Math.log(v.f))}
   if(f==='Abs')return v.f<0?neg(v):v}
  throw 'syn'}
 function postfix(){let v=primary();
  for(;;){const t=peek();if(!t)break;
   if(t.k==='tpl'&&t.it.t==='pow'){take();v=powV(v,t.it.a.length?evalSeq(t.it.a):(()=>{throw 'syn'})())}
   else if(t.k==='tpl'&&t.it.t==='x10'){take();v=mul(v,powV(Q(10n),t.it.a.length?evalSeq(t.it.a):(()=>{throw 'syn'})()))}
   else if(t.k==='!'){take();v=fact(v)}else if(t.k==='%'){take();v=mul(v,Q(1n,100n))}else break}
  return v}
 function unary(){const t=peek();if(t&&(t.k==='−'||t.k==='+')){take();const v=unary();return t.k==='−'?neg(v):v}return postfix()}
 function perm(){let v=unary();while(peek()&&(peek().k==='C'||peek().k==='P')){const k=take().k;v=comb(v,unary(),k==='P')}return v}
 function term(){let v=perm();
  for(;;){const t=peek();if(!t)break;
   if(t.k==='×'){take();v=mul(v,perm())}else if(t.k==='÷'){take();v=mul(v,inv(perm()))}
   else if(startsAtom(t))v=mul(v,perm()); // 2π, 3√2, 2(1+3) — умножение без знака
   else break}
  return v}
 function expr(){let v=term();while(peek()&&(peek().k==='+'||peek().k==='−')){const k=take().k;const w=term();v=k==='+'?add(v,w):add(v,neg(w))}return v}
 if(!toks.length)throw 'syn';const v=expr();if(p<toks.length)throw 'syn';return v;
}
// ---------- показ ответа ----------
function ratApprox(x,maxD){ // x ≈ p/q с q ≤ maxD
 let h0=0,h1=1,k0=1,k1=0,y=x;for(let i=0;i<30;i++){const a=Math.floor(y),h2=a*h1+h0,k2=a*k1+k0;if(k2>maxD)break;h0=h1;h1=h2;k0=k1;k1=k2;
  if(Math.abs(x-h1/k1)<=1e-12*Math.max(1,Math.abs(x)))return[h1,k1];y=1/(y-a);if(!isFinite(y))break}return null}
function exact(v){ // {neg,a,b,c}: (a√b)/c, b=1 — просто дробь
 if(v.q){const [n,d]=v.q;if(d>10n**12n||absB(n)>10n**15n)return null;return{neg:n<0n,a:absB(n),b:1n,c:d}}
 const x=v.f;if(!isFinite(x)||Math.abs(x)>1e12)return null;
 const r=ratApprox(Math.abs(x),2000);if(r&&Math.abs(x)>1e-9)return{neg:x<0,a:B(r[0]),b:1n,c:B(r[1])};
 const s=ratApprox(x*x,10000);if(!s||x===0)return null; // x² — дробь: x = √(p/q) = √(pq)/q, выносим квадраты
 let n=B(s[0])*B(s[1]),c=B(s[1]),a=1n;if(n>10n**9n)return null;
 for(let f=2n;f*f<=n;f++)while(n%(f*f)===0n){n/=f*f;a*=f}
 const g=gcd(a,c);a/=g;c/=g;return{neg:x<0,a,b:n,c}}
function dec(x){if(x===0)return'0';const ax=Math.abs(x);
 if(ax>=1e10||ax<1e-9){const [m,e]=x.toExponential(9).split('e');return m.replace(/\.?0+$/,'').replace('-','−')+'×10<sup>'+e.replace('+','').replace('-','−')+'</sup>'}
 return String(+x.toPrecision(10)).replace('-','−')}
function show(v){
 if(!resDec){const e=exact(v);
  if(e&&!(e.b===1n&&e.c===1n)){const sg=e.neg?'−':'',top=(e.a===1n&&e.b!==1n?'':String(e.a))+(e.b!==1n?'√<span class="cq-sqa">'+e.b+'</span>':'');
   return e.c===1n?sg+top:sg+'<span class="cq-fr"><span>'+top+'</span><span>'+e.c+'</span></span>'}
  if(e&&v.q)return(e.neg?'−':'')+e.a}
 return dec(v.f)}
// ---------- рисование ввода ----------
const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;');
const LBL={'×':'×','÷':'÷','C':'<i>C</i>','P':'<i>P</i>','Ans':'Ans'};
function html(seq,box){let h='';
 const caret=(s,i)=>!shown&&cur.s===s&&cur.i===i?'<span class="cq-cur"></span>':'';
 for(let j=0;j<=seq.length;j++){h+=caret(seq,j);if(j===seq.length)break;const it=seq[j];
  if(it.t==='c'){h+=LBL[it.v]||esc(it.v);continue}
  const S=s=>s.length?html(s):'<span class="cq-box">'+caret(s,0)+'</span>';
  if(it.t==='frac')h+='<span class="cq-fr"><span>'+S(it.a)+'</span><span>'+S(it.b)+'</span></span>';
  else if(it.t==='sqrt')h+='√<span class="cq-sqa">'+S(it.a)+'</span>';
  else if(it.t==='root')h+='<sup class="cq-rn">'+S(it.n)+'</sup>√<span class="cq-sqa">'+S(it.a)+'</span>';
  else if(it.t==='pow')h+='<sup>'+S(it.a)+'</sup>';
  else if(it.t==='x10')h+='×10<sup>'+S(it.a)+'</sup>';
  else if(it.t==='logb')h+='log<sub>'+S(it.n)+'</sub>(<span>'+S(it.a)+'</span>)';
  else if(it.t==='abs')h+='|'+S(it.a)+'|'}
 return h}
// ---------- окно ----------
const css=`#cq{position:fixed;z-index:3000;right:24px;top:70px;width:300px;background:#2c3038;border-radius:16px;box-shadow:0 10px 40px rgba(0,0,0,.35);padding:0 10px 12px;font:14px -apple-system,system-ui,sans-serif;color:#fff;user-select:none;-webkit-user-select:none;touch-action:none;outline:none}
#cq .cq-hd{display:flex;align-items:center;gap:6px;padding:8px 2px 6px;cursor:move;font-size:12.5px;opacity:.85}#cq .cq-hd b{flex:1;font-weight:600}
#cq .cq-x{background:none;border:0;color:#fff;font-size:17px;cursor:pointer;padding:0 4px;opacity:.8}
#cq .cq-lcd{background:#c9d4bd;color:#1b2116;border-radius:8px;padding:5px 9px 6px;min-height:92px;box-shadow:inset 0 2px 5px rgba(0,0,0,.25);font-family:"Times New Roman",Georgia,serif}
#cq .cq-ind{font:600 10px -apple-system,system-ui,sans-serif;height:12px;display:flex;gap:8px;opacity:.75}
#cq .cq-in{font-size:19px;min-height:34px;line-height:1.2;overflow-x:auto;white-space:nowrap;display:flex;align-items:center;scrollbar-width:none}
#cq .cq-in::-webkit-scrollbar{display:none}
#cq .cq-out{font-size:24px;text-align:right;min-height:34px;display:flex;justify-content:flex-end;align-items:center;white-space:nowrap;overflow-x:auto}
#cq .cq-fr{display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;margin:0 2px;font-size:.85em;line-height:1.1}
#cq .cq-fr>span:first-child{border-bottom:1.5px solid currentColor;padding:0 2px}#cq .cq-fr>span{padding:0 2px;display:flex;justify-content:center;align-items:center}
#cq .cq-sqa{border-top:1.5px solid currentColor;padding:0 1px;margin-left:1px;display:inline-flex;align-items:center}
#cq sup,#cq sub{font-size:.65em;display:inline-flex;align-items:center}#cq sup{align-self:flex-start}#cq sub{align-self:flex-end}#cq .cq-rn{margin-right:-3px}
#cq .cq-box{display:inline-block;min-width:9px;height:14px;border:1px dashed rgba(0,0,0,.55);margin:0 1px;vertical-align:middle;position:relative}#cq .cq-box .cq-cur{position:absolute;left:1px;top:0}
#cq .cq-cur{display:inline-block;width:1.5px;height:1em;background:#1b2116;margin:0 -0.75px;animation:cqb 1s steps(1) infinite;vertical-align:middle}
@keyframes cqb{50%{opacity:0}}
#cq .cq-err{font:600 15px -apple-system,system-ui,sans-serif;text-align:right;color:#7a1010}
#cq .cq-k{display:grid;grid-template-columns:repeat(6,1fr);gap:5px;margin-top:9px}#cq .cq-n{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-top:8px}
#cq button.k{position:relative;border:0;border-radius:7px;background:#454b57;color:#fff;font:500 13px -apple-system,system-ui,sans-serif;height:32px;padding:9px 0 0;cursor:pointer;box-shadow:0 2px 0 #1e2127}
#cq button.k:active{transform:translateY(1px);box-shadow:none}
#cq button.k i{position:absolute;top:1px;left:0;right:0;font:normal 9.5px -apple-system,system-ui,sans-serif;color:#f0b43c;pointer-events:none;font-style:normal}
#cq .cq-n button.k{height:38px;font-size:17px;background:#dfe2e8;color:#1d2027;padding:0;box-shadow:0 2px 0 #8b919c}
#cq .cq-n button.k.f{background:#3f6fd8;color:#fff;box-shadow:0 2px 0 #23448f}#cq .cq-n button.k.eq{background:#3f6fd8;color:#fff}
#cq .cq-n button.k.o{background:#c8ccd4}
#cq button.k.sh{background:#c98a14;color:#fff}#cq.shift button.k.sh{background:#f0b43c;color:#2b1d00}
#cq.shift button.k i{color:#ffd36b;font-weight:700}
#cq .cq-hint{font-size:10.5px;opacity:.55;margin-top:7px;line-height:1.3}`;
// [надпись, действие, надпись SHIFT, действие SHIFT]
const K1=[['SHIFT','shift'],['◀','left'],['▶','right'],['▲','up'],['▼','down'],['DRG','drg'],
 ['▫⁄▫','frac'],['√▫','sqrt','∛▫','cbrt'],['x²','sq','x³','cube'],['x^▫','pow','ⁿ√▫','root'],['log','log(','10^▫','tenp'],['ln','ln(','e^▫','ep'],
 ['(−)','neg'],['log▫▫','logb'],['x⁻¹','inv','x!','!'],['sin','sin(','sin⁻¹','sin⁻¹('],['cos','cos(','cos⁻¹','cos⁻¹('],['tan','tan(','tan⁻¹','tan⁻¹('],
 ['S⇔D','sd'],['(','('],[')',')'],['π','π','e','e'],['nCr','C','nPr','P'],['|x|','abs','%','%']];
const K2=[['7'],['8'],['9'],['DEL','del','','',' f'],['AC','ac','','',' f'],['4'],['5'],['6'],['×','×','','',' o'],['÷','÷','','',' o'],
 ['1'],['2'],['3'],['+','+','','',' o'],['−','−','','',' o'],['0'],['.'],['×10ˣ','x10'],['Ans','Ans'],['=','eq','','',' eq']];
let el=null;
function btn(k){const [l,a=l,sl='',sa='',cls='']=k;return'<button class="k'+cls+(a==='shift'?' sh':'')+'" data-a="'+esc(a)+'" data-s="'+esc(sa)+'">'+(sl?'<i>'+sl+'</i>':'')+l+'</button>'}
function build(){
 if(!document.getElementById('cqcss')){const st=document.createElement('style');st.id='cqcss';st.textContent=css;document.head.appendChild(st)}
 el=document.createElement('div');el.id='cq';el.tabIndex=0;
 el.innerHTML='<div class="cq-hd"><b>🧮 Калькулятор</b><button class="cq-x" title="Закрыть (Esc два раза)">✕</button></div><div class="cq-lcd"><div class="cq-ind"></div><div class="cq-in"></div><div class="cq-out"></div></div><div class="cq-k">'+K1.map(btn).join('')+'</div><div class="cq-n">'+K2.map(btn).join('')+'</div><div class="cq-hint">Можно печатать с клавиатуры: цифры, + − * / ^ ( ), Enter — «=», ⌫ — стереть, Esc — сбросить. SHIFT — жёлтые надписи. S⇔D — дробь ⇄ десятичная.</div>';
 document.body.appendChild(el);
 try{const p=JSON.parse(localStorage.getItem('cqpos')||'null');if(p){el.style.left=Math.min(Math.max(0,p[0]),innerWidth-120)+'px';el.style.top=Math.min(Math.max(0,p[1]),innerHeight-60)+'px';el.style.right='auto'}}catch(e){}
 try{deg=localStorage.getItem('cqdeg')!=='0'}catch(e){}
 el.querySelector('.cq-x').onclick=()=>toggle(false);
 el.addEventListener('pointerdown',e=>{e.stopPropagation();const b=e.target.closest('button.k');if(b){e.preventDefault();el.focus({preventScroll:true});press(shift&&b.dataset.s?b.dataset.s:b.dataset.a,b.dataset.a==='shift')}else if(!e.target.closest('.cq-x'))el.focus({preventScroll:true})});
 // перетаскивание за заголовок
 const hd=el.querySelector('.cq-hd');hd.addEventListener('pointerdown',e=>{if(e.target.closest('.cq-x'))return;const r=el.getBoundingClientRect(),dx=e.clientX-r.left,dy=e.clientY-r.top;
  hd.setPointerCapture(e.pointerId);const mv=ev=>{el.style.left=Math.min(Math.max(0,ev.clientX-dx),innerWidth-80)+'px';el.style.top=Math.min(Math.max(0,ev.clientY-dy),innerHeight-40)+'px';el.style.right='auto'};
  const up=()=>{hd.removeEventListener('pointermove',mv);hd.removeEventListener('pointerup',up);try{localStorage.setItem('cqpos',JSON.stringify([parseInt(el.style.left),parseInt(el.style.top)]))}catch(e){}};
  hd.addEventListener('pointermove',mv);hd.addEventListener('pointerup',up)});
 ['pointermove','pointerup','wheel','touchstart','touchmove','click','dblclick'].forEach(t=>el.addEventListener(t,e=>e.stopPropagation(),{passive:true}));
 el.addEventListener('keydown',key);
 draw();
}
let escT=0;
function key(e){if(e.metaKey||e.ctrlKey){if(e.key==='c'||e.key==='с')return;e.stopPropagation();return}e.stopPropagation();
 const k=e.key,m={'Enter':'eq','=':'eq','Backspace':'del','Delete':'ac','ArrowLeft':'left','ArrowRight':'right','ArrowUp':'up','ArrowDown':'down','*':'×','/':'frac',':':'÷','-':'−','^':'pow','p':'π','з':'π','!':'!','%':'%','s':'sin(','c':'cos(','t':'tan(','l':'ln(','r':'sqrt','e':'e'};
 if(k==='Escape'){const t=Date.now();if(t-escT<600)toggle(false);else press('ac');escT=t;e.preventDefault();return}
 const a=/^[0-9.+()]$/.test(k)?k:k===','?'.':m[k];if(!a)return;e.preventDefault();press(a)}
// ---------- нажатия ----------
const OPS=['+','−','×','÷','pow','sq','cube','inv','!','%','x10','C','P','frac'];
function press(a,isShift){
 if(isShift){shift=!shift;draw();return}
 shift=false;err='';
 if(a==='drg'){deg=!deg;try{localStorage.setItem('cqdeg',deg?'1':'0')}catch(e){}if(shown)calc();draw();return}
 if(a==='sd'){if(shown&&res){resDec=!resDec}draw();return}
 if(a==='ac'){root=[];cur={s:root,i:0};shown=false;res=null;draw();return}
 if(shown){ // после «=»: стрелки и DEL — править прежний пример, знак действия — продолжить с Ans, остальное — новый пример
  if(a==='eq'){calc();draw();return}
  if(a==='up'||a==='down'){if(!hist.length)return;hp=Math.max(0,Math.min(hist.length-1,hp+(a==='up'?-1:1)));root=clone(hist[hp]);cur={s:root,i:root.length};calc();draw();return}
  shown=false;
  if(a==='left'||a==='right'||a==='del'){cur={s:root,i:a==='right'?0:root.length};if(a==='del')del();draw();return}
  root=[];cur={s:root,i:0};
  if(OPS.includes(a)&&a!=='frac')root.push(C('Ans')),cur.i=1}
 switch(a){
  case 'left':left();break;case 'right':right();break;case 'up':vert(true);break;case 'down':vert(false);break;case 'del':del();break;
  case 'eq':calc();break;
  case 'frac':ins(T('frac'));break;case 'sqrt':ins(T('sqrt'));break;case 'cbrt':{const t=T('root',{n:[C('3')]});ins(t);cur={s:t.a,i:0}}break;
  case 'root':ins(T('root'));break;case 'logb':ins(T('logb'));break;case 'abs':ins(T('abs'));break;
  case 'pow':ins(T('pow'));break;case 'sq':ins(T('pow',{a:[C('2')]}));break;case 'cube':ins(T('pow',{a:[C('3')]}));break;
  case 'inv':ins(T('pow',{a:[C('−'),C('1')]}));break;case 'x10':ins(T('x10'));break;
  case 'tenp':ins(C('1'));ins(C('0'));ins(T('pow'));break;case 'ep':ins(C('e'));ins(T('pow'));break;
  case 'neg':ins(C('−'));break;
  default:ins(C(a))}
 draw()}
const clone=s=>JSON.parse(JSON.stringify(s));
function calc(){err='';if(!root.length){shown=false;return}
 try{res=evalSeq(root);ans=res;resDec=false;shown=true;
  const h=JSON.stringify(root);if(!hist.length||JSON.stringify(hist[hist.length-1])!==h)hist.push(clone(root));if(hist.length>30)hist.shift();hp=hist.length}
 catch(x){err=x==='math'?'Math ERROR':'Syntax ERROR';res=null;shown=false}}
function draw(){if(!el)return;el.classList.toggle('shift',shift);
 el.querySelector('.cq-ind').innerHTML=(shift?'<span>S</span>':'')+'<span>'+(deg?'D':'R')+'</span>'+(deg?'':'<span>радианы</span>');
 const inp=el.querySelector('.cq-in');inp.innerHTML=html(root)||(shown?'':'<span class="cq-cur"></span>');
 const c=inp.querySelector('.cq-cur');if(c){const x=c.getBoundingClientRect().left-inp.getBoundingClientRect().left+inp.scrollLeft;if(x<inp.scrollLeft+10||x>inp.scrollLeft+inp.clientWidth-10)inp.scrollLeft=x-inp.clientWidth/2}
 el.querySelector('.cq-out').innerHTML=err?'<span class="cq-err">'+err+'</span>':shown&&res?show(res):''}
function toggle(on){if(on===undefined)on=!el||el.hidden;if(!el){if(!on)return;build()}el.hidden=!on;if(on)setTimeout(()=>el.focus({preventScroll:true}),0);
 if(window.uchiCalcState)window.uchiCalcState(on)}
window.uchiCalc=toggle;
window.uchiCalcTest=(seq)=>{root=seq;cur={s:root,i:root.length};calc();return err||show(res)}; // для проверки
})();
