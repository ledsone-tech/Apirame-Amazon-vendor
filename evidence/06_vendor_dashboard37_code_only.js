const MAP0={
/* [line 2: 838385 chars of embedded seed data elided — see the original HTML] */   "name": "Amazon_Vendor_Whole_Mapping_-_UK_-_Main_Data.csv", "rows": [["ASIN", "Channel", "Listings SKU", "Correct SKU", "EAN", "Image Url", "FBM Price", "Vendor Price"], ["B09VL337F9", "LEDSone", "ENC2971", "ENC2971", "5060998962044", "http://dashboard.digitweblk.com/comboproducts/ENC2971.jpg", "1
};
 const INIT={
/* [line 5: 211792 chars of embedded seed data elided — see the original HTML] */   "name": "EditLineItems_-_2026-09-14T110237_496.csv", "rows": [["PO", "Vendor", "Warehouse", "ASIN", "External ID", "External Id Type", "Model Number", "Title", "Availability", "Window Type", "Window start", "Window end", "Expected date", "Quantity Requested", "Expected Quantity", "Unit Cost", "Cur
};
 let H=[],R=[],sortK=null,sortD=1,hidden=new Set(),type="";
 const NUM=new Set(["Quantity Requested","Expected Quantity","Unit Cost"]);
 const $=id=>document.getElementById(id);
 const esc=s=>String(s).replace(/[&<>"]/g,c=>({
  "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"
}
[c]));
 const ci=n=>H.indexOf(n);
 const isCombo=r=>(r[ci("Model Number")]||"").includes("+");
 let MARKET=(()=>{
  try{
    return localStorage.getItem("vd-market")||"UK"
  }
  catch(e){
    return"UK"
  }
  
}
)();
 let POTYPE=(()=>{
  try{
    return localStorage.getItem("vd-potype")||"Weekly"
  }
  catch(e){
    return"Weekly"
  }
  
}
)();
 const editKey=()=>"vd-edit-"+MARKET+(POTYPE==="Weekly"?"":"-"+POTYPE);
 const mkKey=()=>MARKET==="UK"?"vd-mapping":"vd-mapping-"+MARKET;
 function load(name,rows){
    rows=rows.filter(r=>r.length>1||r[0]);
    H=rows[0].map(h=>h.replace(/^\ufeff/,"").trim());
  R=rows.slice(1);
  {
    const wi=H.indexOf("Warehouse");
    if(wi>=0)R=R.map((r,i)=>[r,i]).sort((a,b)=>String(a[0][wi]).trim().localeCompare(String(b[0][wi]).trim())||a[1]-b[1]).map(x=>x[0]);
    
  }
    $("fname").textContent="["+MARKET+" · "+POTYPE+" PO] "+name+" — loaded as-is, "+R.length+" lines";
    fillSel("fPO","PO","All POs");
  fillSel("fWH","Warehouse","All Amazon FCs");
    $("colList").innerHTML=H.map((h,i)=>`<label><input type="checkbox" data-i="${i}" ${hidden.has(i)?"":"checked"}> ${esc(h)}</label>`).join("");
    sortK=null;
  fcRender();
  render();
  window.srender&&window.srender();
  try{
    if(MH.length)mrender()
  }
  catch(e){
    
  }
   
}
 function fillSel(id,col,all){
  const i=ci(col),s=$(id);
  const v=[...new Set(R.map(r=>r[i]))].sort();
    let LB=null;
  if(col==="Warehouse"){
    try{
      const W=whMap(),code=x=>String(x||"").split(" - ")[0].trim().toUpperCase();
      LB={
        
      };
      v.forEach(x=>{
        const n=W[code(x)];
        LB[x]={
          n:n||999,t:n?"WH "+String(n).padStart(2,"0")+" — ":"Cut — "
        };
        
      }
      );
      v.sort((a,b)=>LB[a].n-LB[b].n||a.localeCompare(b));
      
    }
    catch(e){
      LB=null;
      
    }
    
  }
    s.innerHTML=`<option value="">${all} (${v.length})</option>`+v.map(x=>`<option value="${esc(x)}">${LB?LB[x].t:""}${esc(x)}</option>`).join("");
  
}
 function filtered(){
    const q=$("q").value.trim().toLowerCase(),po=$("fPO").value,wh=$("fWH").value;
    let out=R.filter(r=>(!po||r[ci("PO")]===po)&&(!wh||r[ci("Warehouse")]===wh)&&(!type||(type==="combo")===isCombo(r))&&(!q||r.join(" ").toLowerCase().includes(q)));
    if(sortK!==null){
    const n=NUM.has(H[sortK]);
    out=[...out].sort((a,b)=>n?(parseFloat(a[sortK])-parseFloat(b[sortK]))*sortD:String(a[sortK]).localeCompare(b[sortK])*sortD);
    
  }
    return out;
   
}
 // ---- Warehouse (Amazon FC) minimum value check ----
let FCV=(()=>{
  try{
    return Object.assign({
      min:30,auto:true,ovr:{
        
      }
      
    }
    ,JSON.parse(localStorage.getItem("vd-fcv")||"{}"))
  }
  catch(e){
    return{
      min:30,auto:true,ovr:{
        
      }
      
    }
    
  }
  
}
)();
 const saveFcv=()=>{
  try{
    localStorage.setItem("vd-fcv",JSON.stringify(FCV))
  }
  catch(e){
    
  }
  
};
 const fcOf=r=>String(r[ci("Warehouse")]??"").trim();
 // value is checked AFTER stock / MOS check: Send Qty × Unit Cost (computed with no warehouse cut applied)
function fcSummary(){
  const qi=ci("Expected Quantity"),m=new Map();
  R.forEach(r=>{
    const k=fcOf(r);
    if(!m.has(k))m.set(k,{
      fc:k,lines:0,units:0,send:0,val:0
    }
    );
    const o=m.get(k);
    o.lines++;
    o.units+=+r[qi]||0;
    
  }
  );
    let mrN=0;
  try{
    mrN=MR.length
  }
  catch(e){
    
  }
    if(mrN){
    const prev=FCCUT;
    FCCUT=new Set();
    let rows=[];
    try{
      rows=srows()
    }
    finally{
      FCCUT=prev
    }
       rows.forEach(r=>{
      const o=m.get(r.fc);
      if(!o)return;
      const q=+r.send||0;
      o.send+=q;
      o.val+=q*(+r[6]||0);
      
    }
    );
    
  }
    return[...m.values()].sort((a,b)=>a.fc.localeCompare(b.fc)).map(o=>{
    o.val=Math.round(o.val*100)/100;
    const low=o.val<FCV.min,ov=FCV.ovr[o.fc];
    o.low=low;
    o.cut=ov?ov==="cut":(FCV.auto&&low);
    return o;
    
  }
  );
  
}
 let FCCUT=new Set(),MR_READY=false;
 function fcRender(){
  if(!H.length)return;
  setTimeout(()=>{
    try{
      const c=$("fWH").value;
      fillSel("fWH","Warehouse","All Amazon FCs");
      $("fWH").value=c;
      
    }
    catch(e){
      
    }
    
  }
  ,0);
  const L=fcSummary();
  FCCUT=new Set(L.filter(o=>o.cut).map(o=>o.fc));
    const lowN=L.filter(o=>o.low).length,cutV=L.filter(o=>o.cut).reduce((a,o)=>a+o.val,0);
    $("fcsum").textContent=`${L.length} Amazon warehouses (A–Z) — ${lowN} below £${FCV.min} — ${FCCUT.size} cut (£${cutV.toFixed(2)})`;
    $("fctb").innerHTML=L.map((o,ix)=>`<tr class="${o.cut?"fccut":""}"><td>${esc(o.fc)}</td><td class="whn">${o.cut?"—":(L.filter(x=>!x.cut).indexOf(o)+1)}</td><td class="num">${o.lines}</td><td class="num">${o.send} / ${o.units}</td><td class="num${o.low?" lowv":""}">£${o.val.toFixed(2)}</td><td><select class="fcsel" data-fc="${esc(o.fc)}"><option value="">Auto (${FCV.auto&&o.low?"Cut":"Keep"})</option><option value="keep"${FCV.ovr[o.fc]==="keep"?" selected":""}>Keep</option><option value="cut"${FCV.ovr[o.fc]==="cut"?" selected":""}>Cut — remove from all units</option></select></td></tr>`).join("");
  
}
 function fcChanged(){
  fcRender();
  render();
  window.srender&&window.srender();
  
}
 $("fcMin").value=FCV.min;
$("fcAuto").checked=FCV.auto;
 $("fcMin").addEventListener("input",()=>{
  const v=parseFloat($("fcMin").value);
  if(!(v>=0))return;
  FCV.min=v;
  saveFcv();
  fcChanged();
  
}
);
 $("fcAuto").addEventListener("change",()=>{
  FCV.auto=$("fcAuto").checked;
  saveFcv();
  fcChanged();
  
}
);
 $("fctb").addEventListener("change",e=>{
  const s=e.target.closest(".fcsel");
  if(!s)return;
  if(s.value)FCV.ovr[s.dataset.fc]=s.value;
  else delete FCV.ovr[s.dataset.fc];
  saveFcv();
  fcChanged();
  
}
);
 $("fcReset").onclick=()=>{
  FCV.ovr={
    
  };
  saveFcv();
  fcChanged();
  
};
  function render(){
    const rows=filtered(),qi=ci("Quantity Requested"),ui=ci("Unit Cost");
    const units=rows.reduce((s,r)=>s+(+r[qi]||0),0),val=rows.reduce((s,r)=>s+(+r[qi]||0)*(+r[ui]||0),0);
    const sku=new Set(rows.map(r=>r[ci("Model Number")])).size,combos=rows.filter(isCombo).length;
    $("stats").innerHTML=[[rows.length,"PO lines"],[new Set(rows.map(r=>r[ci("PO")])).size,"POs"],[new Set(rows.map(r=>r[ci("Warehouse")])).size,"Amazon FCs"],[sku,"Unique SKUs"],[combos,"Combo lines"],[units.toLocaleString(),"Units requested"],["£"+val.toLocaleString(undefined,{
    minimumFractionDigits:2,maximumFractionDigits:2
  }
  ),"PO value"]]   .map(([b,s])=>`<div class="stat"><b>${b}</b><span>${s}</span></div>`).join("");
    $("count").textContent=`Showing ${rows.length} of ${R.length} lines`;
    const vis=H.map((h,i)=>i).filter(i=>!hidden.has(i));
    $("th").innerHTML="<tr>"+vis.map(i=>`<th data-i="${i}">${esc(H[i])}${sortK===i?` <span class="dir">${sortD>0?"▲":"▼"}</span>`:""}</th>`).join("")+"</tr>";
    $("tb").innerHTML=rows.length?rows.map(r=>(FCCUT.has(fcOf(r))?'<tr class="fccut" title="Warehouse cut: below minimum value">':"<tr>")+vis.map(i=>{
    const h=H[i],v=r[i]??"";
       if(h==="Title")return`<td class="title">${esc(v)}</td>`;
       if(h==="Model Number")return`<td class="sku">${esc(v)}${v.includes("+")?'<span class="combo">Combo</span>':""}</td>`;
       return`<td${NUM.has(h)?' class="num"':""}>${esc(v)}</td>`;
    
  }
  ).join("")+"</tr>").join(""):`<tr><td class="empty" colspan="${vis.length}">No lines match these filters. Clear filters to see all lines.</td></tr>`;
   
}
 $("th").onclick=e=>{
  const t=e.target.closest("th");
  if(!t)return;
  const i=+t.dataset.i;
  sortD=sortK===i?-sortD:1;
  sortK=i;
  render();
  
};
 ["q","fPO","fWH"].forEach(id=>$(id).addEventListener("input",render));
 $("fType").onclick=e=>{
  const b=e.target.closest("button");
  if(!b)return;
  type=b.dataset.v;
  $("fType").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",x===b));
  render();
  
};
 $("colList").onchange=e=>{
  const i=+e.target.dataset.i;
  e.target.checked?hidden.delete(i):hidden.add(i);
  render();
  
};
 $("clr").onclick=()=>{
  $("q").value="";
  $("fPO").value="";
  $("fWH").value="";
  type="";
  $("fType").querySelectorAll("button").forEach((x,k)=>x.setAttribute("aria-pressed",k===0));
  sortK=null;
  render();
  
};
 async function decode(f){
  const buf=await f.arrayBuffer();
  try{
    return new TextDecoder("utf-8",{
      fatal:true
    }
    ).decode(buf)
  }
  catch(e){
    return new TextDecoder("windows-1252").decode(buf)
  }
  
}
 async function readFile(f){
  if(!f)return;
  let rows;
  if(/\.xlsx?$/i.test(f.name)){
    const wb=XLSX.read(await f.arrayBuffer(),{
      type:"array"
    }
    );
    rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{
      header:1,raw:false,defval:""
    }
    );
    
  }
  else{
    const t=await decode(f);
    rows=Papa.parse(t,{
      skipEmptyLines:true
    }
    ).data;
    
  }
  load(f.name+" (uploaded "+new Date().toLocaleTimeString()+")",rows);
  window._autoRefresh&&window._autoRefresh();
  try{
    localStorage.setItem(editKey(),JSON.stringify({
      name:f.name,rows
    }
    ))
  }
  catch(e){
    
  }
  
}
 $("fileIn").onchange=async e=>{
  const f=e.target.files[0];
  await readFile(f);
  e.target.value="";
  
};
 const d=$("drop");
["dragover","dragenter"].forEach(ev=>d.addEventListener(ev,e=>{
  e.preventDefault();
  d.classList.add("on")
}
));
 ["dragleave","drop"].forEach(ev=>d.addEventListener(ev,e=>{
  e.preventDefault();
  d.classList.remove("on")
}
));
 d.addEventListener("drop",e=>readFile(e.dataTransfer.files[0]));
 function setTheme(t){
  if(t==='auto')document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme',t);
    $('theme').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.t===t));
  try{
    localStorage.setItem('vd-theme',t)
  }
  catch(e){
    
  }
  
}
 $('theme').onclick=e=>{
  const b=e.target.closest('button');
  if(b)setTheme(b.dataset.t);
  
};
 let savedT='light';
try{
  savedT=localStorage.getItem('vd-theme')||'light'
}
catch(e){
  
}
 setTheme(savedT);
 document.querySelector(".tabs").onclick=e=>{
  const t=e.target.closest(".tab");
  if(!t)return;
  document.querySelectorAll(".tab").forEach(x=>x.setAttribute("aria-selected",x===t));
  document.querySelectorAll(".panel").forEach(p=>p.hidden=p.id!=="tab-"+t.dataset.tab);
  $("edit-top").hidden=t.dataset.tab!=="edit";
  
};
 function loadEditForMarket(){
  let sv=null;
  try{
    sv=JSON.parse(localStorage.getItem(editKey())||"null")
  }
  catch(e){
    
  }
    if(sv&&sv.rows)load(sv.name,sv.rows);
  else if(MARKET==="UK"&&POTYPE==="Weekly")load(INIT.name,INIT.rows);
  else load("No "+MARKET+" "+POTYPE+" PO Edit Line sheet uploaded yet — use Upload",[INIT.rows[0]]);
  
}
 loadEditForMarket();
 let curName=INIT.name;
 let MH=[],MR=[],mFix="",mName="";
const MLIM=500;
 function mload(name,rows,note){
  rows=rows.filter(r=>r.length>1||r[0]);
  MH=rows[0].map(h=>String(h).replace(/^\ufeff/,"").replace(/\s+/g," ").trim());
  MR=rows.slice(1);
  mName=name;
  maAppend();
  meApply();
  feApply();
    $("mname").textContent=name+" — "+MR.length.toLocaleString()+" mappings"+(note?" ("+note+")":"");
    const ci=MH.indexOf("Channel"),v=[...new Set(MR.map(r=>r[ci]).filter(Boolean))].sort();
    $("mCh").innerHTML=`<option value="">All channels (${v.length})</option>`+v.map(x=>`<option>${esc(x)}</option>`).join("");
  mrender();
  window.srender&&window.srender();
  
}
 // Box size for a mapping row: Box Details matched by ASIN, else by Correct SKU
function mBoxMaps(){
  const m={
    asin:new Map(),sku:new Map()
  };
  try{
    const ai=BH.indexOf("ASIN"),ci2=BH.indexOf("Correct SKU"),bi=BH.indexOf("Box Size");
    if(bi<0)return m;
    BR.forEach(r=>{
      const b=String(r[bi]||"").trim();
      if(!b||b==="-")return;
      const a=String(r[ai]||"").trim().toUpperCase(),k=String(r[ci2]||"").trim().toUpperCase();
      if(a&&!m.asin.has(a))m.asin.set(a,b);
      if(k&&!m.sku.has(k))m.sku.set(k,b);
      
    }
    );
    
  }
  catch(e){
    
  }
  return m;
  
}
 function mBox(r,M){
  const a=String(r[MH.indexOf("ASIN")]||"").trim().toUpperCase(),k=String(r[MH.indexOf("Correct SKU")]||"").trim().toUpperCase();
  const ov=bxGet();
  return ov[k]||M.asin.get(a)||M.sku.get(k)||"";
  
}
 const noCsku=v=>/^(|-|#N\/A|N\/A|NA|#REF!|0)$/i.test(String(v??"").trim());
 function mfiltered(){
  const q=mQ.toLowerCase(),ch=$("mCh").value,ci=MH.indexOf("Channel"),a=MH.indexOf("Listings SKU"),b=MH.indexOf("Correct SKU");
    const M=mBoxMaps(),qs=q.split(/[,\n;]+/).map(x=>x.trim()).filter(Boolean);
  if(mFix==="pomiss")return poMissing().filter(r=>!qs.length||qs.some(x=>r.join(" ").toLowerCase().includes(x)));
  return MR.filter(r=>{
    const bx=mBox(r,M);
    return(!ch||r[ci]===ch)&&(!mFix||(mFix==="nocsku"?noCsku(r[b]):mFix==="nobox"?!bx:mFix==="edited"?((mKey(r) in MEDIT)||(mKey(r) in FEDIT)):(r[a]||"").trim()!==(r[b]||"").trim()))&&(!qs.length||(t=>qs.some(x=>t.includes(x)))((r.join(" ")+" "+bx).toLowerCase()));
    
  }
  );
  
}
 function mrender(){
  {
    $("mPoMiss").textContent=poMissing().length;
    const b2=MH.indexOf("Correct SKU");
    
  }
  const rows=mfiltered(),show=rows.slice(0,MLIM),BM=mBoxMaps(),cix=MH.indexOf("Correct SKU");
    $("mcount").textContent=`Showing ${show.length.toLocaleString()} of ${rows.length.toLocaleString()} matching (${MR.length.toLocaleString()} total)`+(rows.length>MLIM?" — search to narrow down":"");
    $("mth").innerHTML="<tr>"+MH.map((h,i)=>`<th>${esc(h)}</th>`+(i===cix?"<th>Box Size</th>":"")).join("")+"</tr>";
    $("mtb").innerHTML=show.length?show.map(r=>"<tr>"+MH.map((h,i)=>{
    const _c0=((h,i)=>{
      const v=r[i]??"";
      if(/image/i.test(h)&&/^https?:/.test(v))return`<td><a href="${esc(v)}" target="_blank" rel="noopener"><img class="thumb" src="${esc(v)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'No image',className:'noimg'}))"></a></td>`;
         if(i===cix)return meCell(r,v);
      return`<td${/sku/i.test(h)?' class="sku"':""}>${esc(v)}</td>`
    }
    )(h,i);
    const _c=FEF(h)?feCell(r,h,_c0):_c0;
    if(i!==cix)return _c;
    const bx=mBox(r,BM),csk=String(r[cix]||"").trim(),bed=csk&&(csk.toUpperCase() in bxGet());
    return _c+`<td class="mbxcell" data-sku="${esc(csk)}">${bx?`<span class="boxtag">${esc(bx)}</span>`:'<span class="miss">Missing</span>'}${csk&&!r.pseudo?` <button class="edb mbxe" type="button" title="${bx?"Edit":"Add"} box size for ${esc(csk)}">${bx?"✎":"+ Add"}</button>`:""}${bed?' <span class="edtag">edited</span> <button class="edu mbxu" type="button" title="Undo — back to Box Details">Undo</button>':""}</td>`;
    
  }
  ).join("")+"</tr>").join(""):`<tr><td class="empty" colspan="${MH.length}">No mappings match. Clear the search to see all.</td></tr>`;
  
}
 // ---- EAN / Image Url manual edits (saved per market) ----
const feKey=()=>"vd-mapfield-"+MARKET;
let FEDIT={
  
};
 const feLoad=()=>{
  try{
    FEDIT=JSON.parse(localStorage.getItem(feKey())||"{}")||{
      
    }
    
  }
  catch(e){
    FEDIT={
      
    }
    
  }
  
};
const feSave=()=>{
  try{
    localStorage.setItem(feKey(),JSON.stringify(FEDIT))
  }
  catch(e){
    
  }
  
};
 const FEF=h=>h==="EAN"||/image/i.test(h);
 function feApply(){
  feLoad();
  MR.forEach(r=>{
    const e=FEDIT[mKey(r)];
    if(!e)return;
    r.forig=r.forig||{
      
    };
    for(const h in e){
      const i=MH.indexOf(h);
      if(i<0)continue;
      if(!(h in r.forig))r.forig[h]=r[i]??"";
      r[i]=e[h];
      
    }
    
  }
  );
  
}
 function feCell(r,h,inner){
  if(r.pseudo)return inner;
  const k=mKey(r),ed=FEDIT[k]&&(h in FEDIT[k]);
  const btn=` <button class="edb fe" type="button" data-k="${esc(k)}" data-f="${esc(h)}" title="${r[MH.indexOf(h)]?"Edit":"Add"} ${esc(h)}">${r[MH.indexOf(h)]?"✎":"+ Add"}</button>${ed?` <span class="edtag">edited</span> <button class="edu fe" type="button" data-k="${esc(k)}" data-f="${esc(h)}" title="Undo">Undo</button>`:""}`;
  return inner.replace(/<\/td>$/,btn+"</td>");
  
}
 function feSet(k,h,val){
  const i=MH.indexOf(h);
  MR.forEach(r=>{
    if(mKey(r)!==k)return;
    r.forig=r.forig||{
      
    };
    if(!(h in r.forig))r.forig[h]=r[i]??"";
    if(val===null){
      r[i]=r.forig[h];
      if(FEDIT[k]){
        delete FEDIT[k][h];
        if(!Object.keys(FEDIT[k]).length)delete FEDIT[k];
        
      }
      
    }
    else{
      r[i]=val;
      FEDIT[k]=FEDIT[k]||{
        
      };
      FEDIT[k][h]=val;
      
    }
    
  }
  );
  feSave();
  mrender();
  window.srender&&window.srender();
  
}
 $("mtb").addEventListener("click",e=>{
  const b=e.target.closest("button.fe");
  if(!b)return;
  e.stopPropagation();
  const k=b.dataset.k,h=b.dataset.f,td=b.closest("td");
    if(b.classList.contains("edu")){
    feSet(k,h,null);
    return;
    
  }
    const cur=(MR.find(r=>mKey(r)===k)||[])[MH.indexOf(h)]||"";
  td.innerHTML=`<input class="edin" value="${esc(cur)}" placeholder="${esc(h)}" aria-label="${esc(h)}"> <button class="dlb fes" type="button">Save</button> <button class="clear fec" type="button">Cancel</button>`;
  const inp=td.querySelector(".edin");
  inp.focus();
  inp.select();
    const save=()=>{
    let v=inp.value.trim();
    if(h==="EAN"&&v&&!/^\d{8,14}$/.test(v)){
      inp.style.borderColor="#B3261E";
      inp.title="EAN must be 8–14 digits";
      return;
      
    }
    if(/image/i.test(h)&&v&&!/^https?:\/\//i.test(v)){
      inp.style.borderColor="#B3261E";
      inp.title="Paste a full image link (https://…)";
      return;
      
    }
    feSet(k,h,v);
    
  };
    td.querySelector(".fes").onclick=ev=>{
    ev.stopPropagation();
    save();
    
  };
  td.querySelector(".fec").onclick=ev=>{
    ev.stopPropagation();
    mrender();
    
  };
  inp.addEventListener("keydown",ev=>{
    if(ev.key==="Enter")save();
    if(ev.key==="Escape")mrender();
    
  }
  );
  
}
,true);
  // ---- Other Packlist (card layout like the order system's "Others Packlist") ----
const OPH=["Order ID","Image","Barcode","SKU","Quantity","Address 1","Address 2"];
 function opRows(u){
  const po=$("sPO").value,BM=mBoxMaps();
  return unitLines(u,po).map(r=>{
    const fc=String(r.fc||""),i=fc.indexOf(","),o=[r[0],r.img||"",r[2],r[4],r.send,i<0?fc:fc.slice(0,i).trim(),i<0?"":fc.slice(i+1).trim()];
    o.asin=r[1];
    o.csku=r[4];
    o.box=BM.asin.get(String(r[1]||"").trim().toUpperCase())||BM.sku.get(String(r[4]||"").trim().toUpperCase())||"";
    const cs=String(r[4]||"").split("+").map(x=>x.trim()).filter(Boolean);
    o.comps=cs.length>1?cs.map(c=>{
      const m=c.toUpperCase().match(/^(.*?)(\d|A)PK$/);
      return{
        sku:c,img:imgDbUrl(c)||(m?imgDbUrl(m[1]):"")
      };
      
    }
    ):[];
    return o;
    
  }
  );
  
}
 function opImg(r,h){
  const c=[];
  if(r[1])c.push(String(r[1]).trim());
  imgCands(r.asin,r.csku).forEach(x=>{
    if(!c.includes(x))c.push(x);
    
  }
  );
  return c.length?`<img src="${esc(c[0])}" data-alt="${esc(c.slice(1).join("|"))}" alt="" style="height:${h}px" onerror="var a=(this.dataset.alt||'').split('|').filter(Boolean);if(a.length){this.dataset.alt=a.slice(1).join('|');this.src=a[0];}else{this.remove();}">`:"";
  
}
 function opHtml(u){
  const pr=opRows(u),fc=curFc();
    const cards=pr.map(r=>`<li class="card"><div class="po">Order Id - ${esc(r[0])}${r.box?`<div class="pbox">Packing Box - ${esc(r.box)}</div>`:""}</div><div class="mid"><div class="im">${opImg(r,100)}</div><div class="qty">X ${r[4]}</div><div class="info"><div class="bc">${esc(r[2])}</div><div><b>Sku:</b> ${esc(r[3])}</div><div><b>Quantity:</b> ${r[4]}</div></div></div><div class="ad"><div>${esc(r[5])}</div><div>${esc(r[6])}</div></div>${r.comps.length?`<div class="comps">${r.comps.map(c=>`<div class="comp">${c.img?`<img src="${esc(c.img)}" alt="" onerror="this.remove()">`:""}<span>${esc(c.sku)}</span></div>`).join("")}</div>`:""}</li>`).join("");
    return`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Others Packlist - ${esc(u)}</title><style>
@page{size:A4;margin:10mm}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font:13px "Segoe UI",Arial,sans-serif;background:#EDF2F7;color:#212529;margin:0 auto;max-width:900px;padding:8px}@media print{body{background:#fff;max-width:none;padding:0}}
.top{display:flex;justify-content:space-between;align-items:baseline;margin:6px 4px 10px}.top h1{font-size:16px;margin:0}.top h5{font-size:16px;margin:0}
ul{list-style:none;margin:0;padding:0}.card{display:grid;grid-template-columns:17% 1fr 17%;gap:10px;align-items:center;background:#fff;border:3px solid #212529;margin:0 0 8px;padding:14px;font-weight:700;break-inside:avoid}
.po{font-size:12px;padding-left:10px}.mid{display:grid;grid-template-columns:110px 70px 1fr;gap:10px;align-items:center}
.im img{border:2px solid #0d6efd;border-radius:8px;box-shadow:0 1px 3px rgba(0,0,0,.15);display:block;max-width:100px;object-fit:contain;background:#fff}
.qty{background:#cfe2ff;color:#084298;border-radius:999px;text-align:center;padding:4px 6px;font-size:18px}
.info{background:#fff;border-radius:6px;box-shadow:0 1px 3px rgba(0,0,0,.15);padding:8px;font-size:12px;font-weight:400}.info b{font-weight:700}.bc{font-weight:700;border-bottom:1px solid #dee2e6;padding-bottom:6px;margin-bottom:6px}
.ad{font-size:12px}
.pbox{color:#dc3545;margin-top:4px}
.im img{position:relative;transition:transform .15s;cursor:zoom-in}.im img:hover{transform:scale(2.8);transform-origin:left center;z-index:10;border:5px solid #0d6efd;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.25)}@media print{.im img:hover{transform:none}}
.comps{grid-column:2 / 4;display:flex;flex-wrap:wrap;gap:12px;background:#f8f9fa;border-radius:6px;padding:12px}.comp{border:2px solid #ced4da;border-radius:6px;background:#fff;padding:6px;text-align:center;width:150px;font-size:11px}.comp img{width:130px;height:130px;object-fit:contain;display:block;margin:0 auto 4px}
</style></head><body><div class="top"><h1>${MARKET} ${POTYPE} PO · ${esc(u)}${fc?" · "+esc(fc):""} — Others Packlist</h1><h5>Total Products: ${pr.length}</h5></div><ul>${cards}</ul></body></html>`;
  
}
  // ---- Correct SKU manual edits (saved per market, applied on every mapping load) ----
const meKey=()=>"vd-mapedit-"+MARKET;
 let MEDIT={
  
};
const meLoad=()=>{
  try{
    MEDIT=JSON.parse(localStorage.getItem(meKey())||"{}")||{
      
    }
    
  }
  catch(e){
    MEDIT={
      
    }
    
  }
  
};
const meSave=()=>{
  try{
    localStorage.setItem(meKey(),JSON.stringify(MEDIT))
  }
  catch(e){
    
  }
  
};
 const mKey=r=>String(r[MH.indexOf("ASIN")]||"").trim()+"|"+String(r[MH.indexOf("Listings SKU")]||"").trim();
 function meApply(){
  meLoad();
  const c=MH.indexOf("Correct SKU");
  if(c<0)return;
  MR.forEach(r=>{
    const k=mKey(r);
    if(r.orig===undefined)r.orig=r[c]??"";
    if(k in MEDIT)r[c]=MEDIT[k];
    
  }
  );
  
}
 // ---- PO ASINs not in mapping: show in Whole Mapping and let the user add a Correct SKU ----
const maKey=()=>"vd-mapadd-"+MARKET;
let MADD={
  
};
 const maLoad=()=>{
  try{
    MADD=JSON.parse(localStorage.getItem(maKey())||"{}")||{
      
    }
    
  }
  catch(e){
    MADD={
      
    }
    
  }
  
};
const maSave=()=>{
  try{
    localStorage.setItem(maKey(),JSON.stringify(MADD))
  }
  catch(e){
    
  }
  
};
 function maRow(o,pseudo){
  const r=MH.map(h=>h==="ASIN"?o.asin:h==="Channel"?(pseudo?"PO — not in mapping":"Added in dashboard"):h==="Listings SKU"?o.lsku:h==="Correct SKU"?(o.csku||""):h==="EAN"?(o.ean||""):/image/i.test(h)?(o.img||""):"");
  if(pseudo)r.pseudo=true;
  else r.added=true;
  r.orig=o.csku||"";
  return r;
  
}
 function maAppend(){
  maLoad();
  const have=new Set(MR.map(r=>String(r[MH.indexOf("ASIN")]||"").trim()));
  Object.values(MADD).forEach(o=>{
    if(!have.has(o.asin))MR.push(maRow(o,false));
    
  }
  );
  
}
 function poMissing(){
  let n=0;
  try{
    n=H.length
  }
  catch(e){
    
  }
  if(!n||!MH.length)return[];
  const m=smap(),ai=ci("ASIN"),mi=ci("Model Number"),ei=ci("External ID"),seen=new Set(),out=[];
    R.forEach(r=>{
    const a=String(r[ai]||"").trim();
    if(!a||m.has(a)||seen.has(a))return;
    seen.add(a);
    out.push(maRow({
      asin:a,lsku:String(r[mi]||"").trim(),ean:String(r[ei]||"").trim()
    }
    ,true));
    
  }
  );
  return out;
  
}
 function meCell(r,v){
    if(r.pseudo)return`<td class="sku edcell pseudo" data-asin="${esc(r[MH.indexOf("ASIN")])}" data-lsku="${esc(r[MH.indexOf("Listings SKU")])}" data-ean="${esc(r[MH.indexOf("EAN")]??"")}"><span class="miss">Not in mapping</span> <button class="edb" type="button" title="Add Correct SKU">✎ Add</button></td>`;
    if(r.added)return`<td class="sku edcell added" data-asin="${esc(r[MH.indexOf("ASIN")])}"><span class="edv">${esc(v)}</span> <span class="edtag">added</span> <button class="edu" type="button" title="Remove this added mapping">Undo</button></td>`;
  const k=mKey(r),ed=k in MEDIT;
  return`<td class="sku edcell${ed?" edited":""}" data-k="${esc(k)}"><span class="edv">${esc(v)}</span> <button class="edb" type="button" title="Edit Correct SKU" aria-label="Edit Correct SKU">✎</button>${ed?` <span class="edtag" title="Original: ${esc(r.orig)}">edited</span> <button class="edu" type="button" title="Undo edit — back to ${esc(r.orig)}">Undo</button>`:""}</td>`;
  
}
 function meSet(k,val){
  const c=MH.indexOf("Correct SKU");
  MR.forEach(r=>{
    if(mKey(r)!==k)return;
    if(val===null||val===r.orig){
      delete MEDIT[k];
      r[c]=r.orig;
      
    }
    else{
      MEDIT[k]=val;
      r[c]=val;
      
    }
    
  }
  );
  meSave();
  mrender();
  window.srender&&window.srender();
  
}
 $("mtb").addEventListener("click",e=>{
  const td=e.target.closest(".edcell");
  if(!td)return;
  const k=td.dataset.k;
    if(td.classList.contains("added")&&e.target.closest(".edu")){
    const a=td.dataset.asin;
    delete MADD[a];
    maSave();
    MR=MR.filter(r=>!(r.added&&String(r[MH.indexOf("ASIN")]).trim()===a));
    mrender();
    window.srender&&window.srender();
    return;
    
  }
    if(td.classList.contains("pseudo")){
    if(e.target.closest(".edb")){
      td.innerHTML=`<input class="edin" placeholder="Correct SKU" aria-label="Correct SKU"> <input class="edin edimg" placeholder="Image Url (optional, https://…)" aria-label="Image Url"> <button class="dlb eds" type="button">Save</button> <button class="clear edc" type="button">Cancel</button>`;
      const inp=td.querySelector(".edin");
      inp.focus();
      inp.addEventListener("keydown",ev=>{
        if(ev.key==="Enter")td.querySelector(".eds").click();
        if(ev.key==="Escape")mrender();
        
      }
      );
      return;
      
    }
       if(e.target.closest(".eds")){
      const v=td.querySelector(".edin").value.trim().toUpperCase();
      if(!v){
        td.querySelector(".edin").focus();
        return;
        
      }
      const im=(td.querySelector(".edimg")||{
        
      }
      ).value||"";
      if(im.trim()&&!/^https?:\/\//i.test(im.trim())){
        td.querySelector(".edimg").style.borderColor="#B3261E";
        td.querySelector(".edimg").title="Paste a full image link (https://…)";
        return;
        
      }
      const o={
        asin:td.dataset.asin,lsku:td.dataset.lsku,ean:td.dataset.ean,csku:v,img:im.trim()
      };
      MADD[o.asin]=o;
      maSave();
      MR.push(maRow(o,false));
      mrender();
      window.srender&&window.srender();
      return;
      
    }
       if(e.target.closest(".edc"))mrender();
    return;
    
  }
    if(e.target.closest(".edu")){
    meSet(k,null);
    return;
    
  }
    if(e.target.closest(".edb")){
    const cur=td.querySelector(".edv").textContent;
    td.innerHTML=`<input class="edin" value="${esc(cur)}" aria-label="Correct SKU"> <button class="dlb eds" type="button">Save</button> <button class="clear edc" type="button">Cancel</button>`;
    const inp=td.querySelector(".edin");
    inp.focus();
    inp.select();
       inp.addEventListener("keydown",ev=>{
      if(ev.key==="Enter")td.querySelector(".eds").click();
      if(ev.key==="Escape")mrender();
      
    }
    );
    return;
    
  }
    if(e.target.closest(".eds")){
    const v=td.querySelector(".edin").value.trim().toUpperCase();
    if(!v){
      td.querySelector(".edin").focus();
      return;
      
    }
    meSet(k,v);
    return;
    
  }
    if(e.target.closest(".edc"))mrender();
  
}
);
  let mQ="";
const mSearch=()=>{
  mQ=$("mq").value.trim();
  if(mQ&&mFix&&mFix!=="pomiss"){
    mFix="";
    $("mFix").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",x.dataset.v===""));
    
  }
  mrender();
  
};
 $("mGo").onclick=mSearch;
$("mq").addEventListener("keydown",e=>{
  if(e.key==="Enter")mSearch();
  
}
);
 $("mq").addEventListener("search",()=>{
  if(!$("mq").value){
    mQ="";
    mrender();
    
  }
  
}
);
 $("mClr").onclick=()=>{
  $("mq").value="";
  mQ="";
  mrender();
  
};
$("mCh").addEventListener("input",mrender);
 $("mFix").onclick=e=>{
  const b=e.target.closest("button");
  if(!b)return;
  mFix=b.dataset.v;
  $("mFix").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",x===b));
  mrender();
  
};
 $("mFile").onchange=async e=>{
  const f=e.target.files[0];
  if(!f)return;
  const rows=Papa.parse(await decode(f),{
    skipEmptyLines:true
  }
  ).data;
    try{
    localStorage.setItem(mkKey(),JSON.stringify({
      name:f.name,rows,at:new Date().toLocaleString()
    }
    ));
    $("mReset").hidden=false;
    mload(f.name,rows,"saved");
    window._autoRefresh&&window._autoRefresh();
    
  }
  catch(err){
    mload(f.name,rows,"not saved — file too large for browser storage");
    
  }
  e.target.value="";
  
};
 $("mReset").onclick=()=>{
  try{
    localStorage.removeItem(mkKey())
  }
  catch(e){
    
  }
  $("mReset").hidden=true;
  mapDefault();
  
};
 // ---- Box Details (UK vendor box details system) ----
const BOX0={
/* [line 1023: 276011 chars of embedded seed data elided — see the original HTML] */   "name": "Amazon Vendor All Listings Details - 2026 - Main Data (updated)", "rows": [["ASIN", "EAN", "Channel", "Listings SKU", "Correct SKU", "Box Size", "Asin Link", "FBM Price", "VEN Price", "Image Url"], ["B0CG3GTY9C", "5056756304676", "LEDSone", "WSOSBDBM+icu", "WSOSBDBM", "", "https://www.ama
};
let BH=[],BR=[],bFix="";
const BLIM=500;
 function bload(name,rows,note){
  rows=rows.filter(r=>r.some(v=>String(v??"").trim()));
  BH=rows[0].map(h=>String(h??"").replace(/\s+/g," ").trim());
  BR=rows.slice(1).map(r=>BH.map((_,i)=>String(r[i]??"").replace(/\s+/g," ").trim()));
    $("bname").textContent=name+" — "+BR.length.toLocaleString()+" rows"+(note?" ("+note+")":"");
  const bi=BH.indexOf("Box Size"),v=[...new Set(BR.map(r=>r[bi]).filter(x=>x&&x!=="-"))].sort();
    $("bBox").innerHTML=`<option value="">All box sizes (${v.length})</option>`+v.map(x=>`<option>${esc(x)}</option>`).join("");
  brender();
  try{
    if(MH.length)mrender()
  }
  catch(e){
    
  }
  
}
 function bfiltered(){
  const q=$("bq").value.trim().toLowerCase(),bx=$("bBox").value,bi=BH.indexOf("Box Size");
    return BR.filter(r=>{
    const b=r[bi]||"",has=!!b&&b!=="-";
    return(!bx||b===bx)&&(!bFix||(bFix==="has")===has)&&(!q||r.join(" ").toLowerCase().includes(q));
    
  }
  );
  
}
 function brender(){
  const rows=bfiltered(),show=rows.slice(0,BLIM),bi=BH.indexOf("Box Size");
    $("bcount").textContent=`Showing ${show.length.toLocaleString()} of ${rows.length.toLocaleString()} matching (${BR.length.toLocaleString()} total, ${BR.filter(r=>r[bi]&&r[bi]!=="-").length.toLocaleString()} with box size)`+(rows.length>BLIM?" — search to narrow down":"");
    $("bth").innerHTML="<tr>"+BH.map(h=>`<th>${esc(h)}</th>`).join("")+"</tr>";
    $("btb").innerHTML=show.length?show.map(r=>"<tr>"+BH.map((h,i)=>{
    const v=r[i]??"";
       if(/image/i.test(h))return/^https?:/.test(v)?`<td><a href="${esc(v)}" target="_blank" rel="noopener"><img class="thumb" src="${esc(v)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'No image',className:'noimg'}))"></a></td>`:'<td><span class="noimg">No image</span></td>';
  if(/link/i.test(h)&&/^https?:/.test(v))return`<td><a href="${esc(v)}" target="_blank" rel="noopener" style="color:var(--teal)">Open</a></td>`;
       if(h==="Box Size")return`<td>${v&&v!=="-"?`<span class="boxtag">${esc(v)}</span>`:'<span class="miss">Missing</span>'}</td>`;
       return`<td${/sku/i.test(h)?' class="sku"':/price/i.test(h)?' class="num"':""}>${esc(v)}</td>`;
    
  }
  ).join("")+"</tr>").join(""):`<tr><td class="empty" colspan="${BH.length}">No rows match. Clear the search to see all.</td></tr>`;
  
}
 $("bq").addEventListener("input",brender);
$("bBox").addEventListener("input",brender);
 $("bFix").onclick=e=>{
  const b=e.target.closest("button");
  if(!b)return;
  bFix=b.dataset.v;
  $("bFix").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",x===b));
  brender();
  
};
 $("bFile").onchange=async e=>{
  const f=e.target.files[0];
  if(!f)return;
  let rows;
    if(/\.xlsx?$/i.test(f.name)){
    const wb=XLSX.read(await f.arrayBuffer(),{
      type:"array"
    }
    );
    const sn=wb.SheetNames.includes("Main_Data")?"Main_Data":wb.SheetNames[0];
    rows=XLSX.utils.sheet_to_json(wb.Sheets[sn],{
      header:1,raw:false,defval:""
    }
    );
    
  }
    else rows=Papa.parse(await decode(f),{
    skipEmptyLines:true
  }
  ).data;
    try{
    localStorage.setItem(boxKey(),JSON.stringify({
      name:f.name,rows,at:new Date().toLocaleString()
    }
    ));
    $("bReset").hidden=false;
    bload(f.name,rows,"saved");
    
  }
  catch(err){
    bload(f.name,rows,"not saved — file too large for browser storage");
    
  }
  e.target.value="";
  window.srender&&window.srender();
  
};
 $("bReset").onclick=()=>{
  try{
    localStorage.removeItem(boxKey())
  }
  catch(e){
    
  }
  $("bReset").hidden=true;
  boxDefault();
  window.srender&&window.srender();
  
};
 document.querySelector(".bdl").onclick=async e=>{
  const b=e.target.closest("button");
  if(!b)return;
  if(!window._dls){
    $("bcount").textContent="Download is not available here";
    return;
    
  }
    const rows=[BH].concat(bfiltered()),base="Box_Details_"+MARKET+"_"+new Date().toISOString().slice(0,10);
  let file,data;
    if(b.dataset.f==="csv"){
    file=base+".csv";
    data="\ufeff"+Papa.unparse(rows);
    
  }
  else{
    const ws=XLSX.utils.aoa_to_sheet(rows);
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,"Box Details");
    file=base+".xlsx";
    data=new Blob([XLSX.write(wb,{
      bookType:"xlsx",type:"array"
    }
    )]);
    
  }
    try{
    await window._dls.save({
      filename:file,data
    }
    );
    
  }
  catch(err){
    
  }
  
};
 const boxKey=()=>MARKET==="UK"?"vd-box3":"vd-box3-"+MARKET;
 function boxDefault(){
  if(MARKET==="UK"){
    bload(BOX0.name,BOX0.rows);
    return;
    
  }
  let uk=null;
  try{
    uk=JSON.parse(localStorage.getItem("vd-box3")||"null")
  }
  catch(e){
    
  }
  const src=uk&&uk.rows?uk:BOX0;
  bload(src.name,src.rows,"UK box details — used for "+MARKET+" until a "+MARKET+" file is uploaded");
  
}
 function bLoadMarket(){
  let sv=null;
  try{
    sv=JSON.parse(localStorage.getItem(boxKey())||"null")
  }
  catch(e){
    
  }
  if(sv&&sv.rows){
    $("bReset").hidden=false;
    bload(sv.name,sv.rows,"saved "+sv.at);
    
  }
  else{
    $("bReset").hidden=true;
    boxDefault();
    
  }
  
}
 bLoadMarket();
  // ---- Box Summary: overall (all units) SKU qty + box size, and units per box size ----
// ---- Box size manual edits per Correct SKU (saved per market; override Box Details everywhere) ----
const bxKey=()=>"vd-boxedit-"+MARKET;
 const bxGet=()=>{
  try{
    return JSON.parse(localStorage.getItem(bxKey())||"{}")||{
      
    }
    
  }
  catch(e){
    return{
      
    }
    
  }
  
};
 const bxSet=(sku,v)=>{
  const o=bxGet(),k=String(sku).trim().toUpperCase();
  if(v)o[k]=v;
  else delete o[k];
  try{
    localStorage.setItem(bxKey(),JSON.stringify(o))
  }
  catch(e){
    
  }
  
};
 const bxOptions=()=>{
  const s=new Set();
  try{
    const bi=BH.indexOf("Box Size");
    BR.forEach(r=>{
      const b=String(r[bi]||"").trim();
      if(b&&b!=="-")s.add(b);
      
    }
    );
    
  }
  catch(e){
    
  }
  Object.values(bxGet()).forEach(v=>s.add(v));
  return[...s].sort();
  
};
 function boxMap(){
  const ci2=BH.indexOf("Correct SKU"),bi=BH.indexOf("Box Size"),m=new Map();
  if(ci2<0||bi<0)return m;
  BR.forEach(r=>{
    const k=String(r[ci2]||"").trim().toUpperCase(),b=String(r[bi]||"").trim();
    if(k&&b&&!m.has(k))m.set(k,b);
    
  }
  );
  const ov=bxGet();
  for(const k in ov)m.set(k,ov[k]);
  m.ov=ov;
  return m;
  
}
 function boxSumData(){
  const po=$("sPO").value,bm=boxMap(),sk=new Map();
    withFc("",()=>srows()).filter(r=>r[4]&&(BSALL?PLU:[UNIT]).includes(r[12])&&r.send>0&&(!po||r[0]===po)&&(!$("sFcF").value||fcCode(r.fc)===$("sFcF").value)).forEach(r=>{
    const k=String(r[4]).trim();
    if(!sk.has(k))sk.set(k,{
      sku:k,q:0,box:bm.get(k.toUpperCase())||""
    }
    );
    sk.get(k).q+=r.send;
    
  }
  );
    const L=[...sk.values()],bx=new Map();
  L.forEach(o=>{
    const k=o.box||"(no box size)";
    if(!bx.has(k))bx.set(k,{
      box:k,units:0,skus:0
    }
    );
    const b=bx.get(k);
    b.units+=o.q;
    b.skus++;
    
  }
  );
  return{
    L,B:[...bx.values()]
  };
  
}
 function boxSumRender(){
  const{
    L,B
  }
  =boxSumData(),tot=L.reduce((a,o)=>a+o.q,0),miss=L.filter(o=>!o.box).length;
    $("scount").textContent=`Box Summary (${BSALL?"all units":UNIT}): ${L.length} SKUs — ${tot.toLocaleString()} units — ${B.length} box sizes — ${miss} SKUs without box size`;
    $("bsL").innerHTML=L.map(o=>{
    const ed=(o.sku.toUpperCase() in bxGet());
    return`<tr><td class="sku">${esc(o.sku)}</td><td class="num">${o.q}</td><td class="bxcell" data-sku="${esc(o.sku)}">${o.box?`<span class="boxtag">${esc(o.box)}</span>`:'<span class="miss">Missing</span>'} <button class="edb bxe" type="button" title="${o.box?"Edit":"Add"} box size">${o.box?"✎":"+ Add"}</button>${ed?' <span class="edtag">edited</span> <button class="edu bxu" type="button" title="Undo — back to Box Details">Undo</button>':""}</td></tr>`;
    
  }
  ).join("")||'<tr><td class="empty" colspan="3">No lines to send.</td></tr>';
    $("bsB").innerHTML=B.map(b=>`<tr><td>${b.box==="(no box size)"?'<span class="miss">(no box size)</span>':`<span class="boxtag">${esc(b.box)}</span>`}</td><td class="num">${b.skus}</td><td class="num"><b>${b.units.toLocaleString()}</b></td></tr>`).join("");
  
}
 $("bsAll").addEventListener("change",()=>{
  BSALL=$("bsAll").checked;
  window.srender();
  
}
);
 $("mtb").addEventListener("click",e=>{
  const td=e.target.closest(".mbxcell");
  if(!td)return;
  const sku=td.dataset.sku,redraw=()=>{
    try{
      mrender()
    }
    catch(x){
      
    }
    window.srender&&window.srender();
    
  };
    if(e.target.closest(".mbxu")){
    e.stopPropagation();
    bxSet(sku,"");
    redraw();
    return;
    
  }
    if(e.target.closest(".mbxe")){
    e.stopPropagation();
    const cur=(td.querySelector(".boxtag")||{
      
    }
    ).textContent||"";
    td.innerHTML=`<input class="edin" list="mbxList" value="${esc(cur)}" placeholder="e.g. a1box (5*5*5 in)" aria-label="Box size"><datalist id="mbxList">${bxOptions().map(o=>`<option value="${esc(o)}">`).join("")}</datalist> <button class="dlb mbxs" type="button">Save</button> <button class="clear mbxc" type="button">Cancel</button>`;
    const inp=td.querySelector(".edin");
    inp.focus();
    inp.select();
       const save=()=>{
      const v=inp.value.trim();
      if(!v){
        inp.focus();
        return;
        
      }
      bxSet(sku,v);
      redraw();
      
    };
    td.querySelector(".mbxs").onclick=ev=>{
      ev.stopPropagation();
      save();
      
    };
    td.querySelector(".mbxc").onclick=ev=>{
      ev.stopPropagation();
      redraw();
      
    };
    inp.addEventListener("keydown",ev=>{
      if(ev.key==="Enter")save();
      if(ev.key==="Escape")redraw();
      
    }
    );
    
  }
  
}
,true);
 $("bsL").addEventListener("click",e=>{
  const td=e.target.closest(".bxcell");
  if(!td)return;
  const sku=td.dataset.sku,redraw=()=>{
    window.srender&&window.srender();
    try{
      if(MH.length)mrender()
    }
    catch(x){
      
    }
    
  };
    if(e.target.closest(".bxu")){
    bxSet(sku,"");
    redraw();
    return;
    
  }
    if(e.target.closest(".bxe")){
    const cur=(td.querySelector(".boxtag")||{
      
    }
    ).textContent||"";
    td.innerHTML=`<input class="edin" list="bxList" value="${esc(cur)}" placeholder="e.g. a1box (5*5*5 in)" aria-label="Box size"><datalist id="bxList">${bxOptions().map(o=>`<option value="${esc(o)}">`).join("")}</datalist> <button class="dlb bxs" type="button">Save</button> <button class="clear bxc" type="button">Cancel</button>`;
    const inp=td.querySelector(".edin");
    inp.focus();
    inp.select();
       const save=()=>{
      const v=inp.value.trim();
      if(!v){
        inp.focus();
        return;
        
      }
      bxSet(sku,v);
      redraw();
      
    };
    td.querySelector(".bxs").onclick=save;
    td.querySelector(".bxc").onclick=redraw;
    inp.addEventListener("keydown",ev=>{
      if(ev.key==="Enter")save();
      if(ev.key==="Escape")redraw();
      
    }
    );
    
  }
  
}
);
 document.querySelector(".bsdl").onclick=async e=>{
  const b=e.target.closest("button");
  if(!b)return;
  if(!window._dls){
    $("bsmsg").textContent="Download is not available here";
    return;
    
  }
    const{
    B
  }
  =boxSumData(),C=[["Box size","Units"]].concat(B.map(x=>[x.box==="(no box size)"?"":x.box,x.units]));
    const base="Box_Units_"+MARKET+"_"+POTYPE+"_"+new Date().toISOString().slice(0,10);
  let file,data;
    if(b.dataset.f==="csv"){
    file=base+".csv";
    data="\ufeff"+Papa.unparse(C);
    
  }
    else{
    const wb=XLSX.utils.book_new(),ws=XLSX.utils.aoa_to_sheet(C);
    ws["!cols"]=[{
      wch:24
    }
    ,{
      wch:10
    }
    ];
    XLSX.utils.book_append_sheet(wb,ws,"Box size Units");
    file=base+".xlsx";
    data=new Blob([XLSX.write(wb,{
      bookType:"xlsx",type:"array"
    }
    )]);
    
  }
    try{
    await window._dls.save({
      filename:file,data
    }
    );
    $("bsmsg").textContent="Saved "+file;
    
  }
  catch(err){
    $("bsmsg").textContent=err&&err.code==="declined"?"":"Download failed";
    
  }
  
};
  const MAP_DE={
/* [line 1484: 71421 chars of embedded seed data elided — see the original HTML] */   "name": "Vendor_Whole_Mapping_Sheet_-_DE.xlsx (whole_mapping + Main_Data)", "rows": [["ASIN", "Channel", "Listings SKU", "Correct SKU", "EAN", "Image Url", "FBM Price", "Vendor Price"], ["B0CKBCP377", "Amazon DE", "CRSF2003BM-DE", "CRSF2003BM", "5060998969722", "https://dashboard.digitweblk.com/Pr
};
 function mapDefault(){
  if(MARKET==="UK")mload(MAP0.name,MAP0.rows);
  else if(MARKET==="DE")mload(MAP_DE.name,MAP_DE.rows);
  else mload("No "+MARKET+" mapping uploaded yet — use Upload new mapping CSV",[MAP0.rows[0]]);
  
}
 let REFMSG="";
let sSt="",sWhT="F2&F3",UNIT="",sView="Lines",BSALL=false;
const PLU=["F2&F3","Unit 3","Unit 4"];
 const PLH=["Order ID","Lineitem name","Lineitem SKU","Lineitem quantity","Shipping address line1","Shipping address line2"];
 const TRH=["PO","Vendor","Warehouse","External ID","Model Number","Quantity Requested","Correct"];
 function trRows(u){
  const po=$("sPO").value;
  return unitLines(u,po).map(r=>[r[0],r.vendor,r.fc,r[2],r[3],r.send,r[4]]);
  
}
 const modeOf=()=>sWhT==="OtherPL"?{
  h:OPH,rows:opRows,name:"Other_Packlist",title:"Other Packlist",q:4,sku:3
}
:sWhT==="NewFormat"?{
  h:NFH,rows:nfRows,name:"New_Format",title:"New Format",q:6,sku:2
}
:sWhT==="Barcode"?{
  h:["Page","Position","Label text","Barcode (Lineitem name)","Lineitem SKU","Order ID"],rows:u=>{
    const L=bcRows(u),n=Math.ceil(L.length/BC.per)||1,d=bcDateStr();
    return L.map((x,i)=>[`${Math.floor(i/BC.per)+1} / ${n}`,i%BC.per+1,x.wh+" - "+d,x.code,x.sku,x.po]);
    
  }
  ,name:"Barcode",title:"Barcode",q:-1,sku:4
}
:sWhT==="Transfer"?{
  h:TRH,rows:trRows,name:"Warehouse_Transfer",title:"Warehouse Transfer",q:5,sku:6
}
:{
  h:PLH,rows:plRows,name:"Packlist",title:"Packlist",q:3,sku:2
};
 // Barcode labels — geometry measured from the sample Barcode.pdf (points, A4 595.28 × 841.89)
const BC={
  cols:3,rows:9,per:27,x0:28.8,y0:28.8,w:171.5,h:76.9,px:183.1,py:88.4,head:17.7,barTop:21.7,barH:34.7,barW:124.8,num:65.2,fsHead:7.5,fsNum:7.8
};
 const pad2=n=>String(n).padStart(2,"0");
 function bcDateStr(){
  const v=$("bcDate").value;
  if(!v){
    const d=new Date();
    return pad2(d.getDate())+"."+pad2(d.getMonth()+1)+"."+d.getFullYear();
    
  }
  const[y,m,dd]=v.split("-");
  return dd+"."+m+"."+y;
  
}
 function bcRows(u){
  const pos={
    
  }
  ,out=[],G=whMap(u);
  plRows(u).forEach(r=>{
    const fk=fcCode(r[4]);
    if(!(fk in pos))pos[fk]=G[fk]||Object.keys(pos).length+1;
    const q=Math.max(0,+r[3]||0);
    for(let k=0;
    k<q;
    k++)out.push({
      po:r[0],code:String(r[1]).trim(),sku:r[2],wh:"WH "+pad2(pos[fk])
    }
    );
    
  }
  );
  return out;
  
}
 const EL=["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"],EPAR=["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"];
 const ER=EL.map(c=>c.replace(/./g,b=>b==="0"?"1":"0")),EG=ER.map(c=>c.split("").reverse().join(""));
 function bcBits(code){
  let c=code.replace(/\s/g,"");
  if(/^\d{12}$/.test(c))c="0"+c;
    if(/^\d{13}$/.test(c)){
    const d=c.split("").map(Number),par=EPAR[d[0]];
    let b="101";
    for(let i=1;
    i<=6;
    i++)b+=(par[i-1]==="L"?EL:EG)[d[i]];
    b+="01010";
    for(let i=7;
    i<=12;
    i++)b+=ER[d[i]];
    return b+"101";
    
  }
    try{
    const o={
      
    };
    JsBarcode(o,code||" ",{
      format:"CODE128"
    }
    );
    return(o.encodings||[]).map(e=>e.data).join("");
    
  }
  catch(e){
    return"";
    
  }
  
}
 function bcPdf(u){
  const L=bcRows(u),date=bcDateStr(),{
    jsPDF
  }
  =window.jspdf,doc=new jsPDF({
    unit:"pt",format:"a4"
  }
  ),N=Math.ceil(L.length/BC.per)||1;
    L.forEach((x,i)=>{
    const pg=Math.floor(i/BC.per),k=i%BC.per;
    if(k===0){
      if(pg>0)doc.addPage();
      doc.setFont("helvetica","bold");
      doc.setFontSize(8);
      doc.setTextColor(85);
      doc.text(`${pg+1} / ${N}`,580.5,831,{
        align:"right"
      }
      );
      
    }
       const cx=BC.x0+(k%BC.cols)*BC.px,cy=BC.y0+Math.floor(k/BC.cols)*BC.py,mid=cx+BC.w/2;
       doc.setLineDashPattern([2,2],0);
    doc.setLineWidth(.5);
    doc.setDrawColor(200);
    doc.rect(cx,cy,BC.w,BC.h,"S");
    doc.setLineDashPattern([],0);
       doc.setFont("helvetica","normal");
    doc.setTextColor(0);
    doc.setFontSize(BC.fsHead);
    doc.text(x.wh+" - "+date,mid,cy+BC.head,{
      align:"center"
    }
    );
       const bits=bcBits(x.code),m=BC.barW/(bits.length||1),bx=mid-BC.barW/2;
    doc.setFillColor(0);
       for(let j=0;
    j<bits.length;
    ){
      if(bits[j]==="1"){
        let e=j;
        while(bits[e]==="1")e++;
        doc.rect(bx+j*m,cy+BC.barTop,(e-j)*m,BC.barH,"F");
        j=e;
        
      }
      else j++;
      
    }
       doc.setFontSize(BC.fsNum);
    doc.text(x.code,mid,cy+BC.num,{
      align:"center"
    }
    );
    
  }
  );
    return doc.output("blob");
  
}
 $("bcDate").addEventListener("input",()=>window.srender&&window.srender());
 {
  const d=new Date();
  $("bcDate").value=d.getFullYear()+"-"+pad2(d.getMonth()+1)+"-"+pad2(d.getDate());
  
}
 const NFH=["WH No","Image","Lineitem SKU","Address 1","PO ID","Barcode","Quantity","Box No"];
 let nfTouched=false,nfLastU="";
 // warehouse number within the whole unit (A–Z), so a Bulk per-warehouse file keeps its unit number
function whMap(u){
  // one WH No per shipped Amazon warehouse for the whole PO file (A–Z); cut warehouses get no number
   const m={
    
  };
  [...new Set(R.map(r=>fcOf(r)))].filter(f=>!FCCUT.has(f)).sort((a,b)=>a.localeCompare(b)).forEach(f=>{
    const k=fcCode(f);
    if(!(k in m))m[k]=Object.keys(m).length+1;
    
  }
  );
  return m;
  
}
 function nfRows(u){
  const po=$("sPO").value,pos={
    
  }
  ,G=whMap(u);
  let prev=null;
  return unitLines(u,po).map(r=>{
    const fk=fcCode(r.fc),isNew=!(fk in pos);
    if(isNew)pos[fk]=G[fk]||Object.keys(pos).length+1;
    const i=r.fc.indexOf(","),row=[isNew?String(pos[fk]):"",r.img,r[4],i<0?r.fc:r.fc.slice(0,i).trim(),r[0],r[2],r.send,""];
    row.first=prev!==null&&prev!==fk;
    prev=fk;
    row.fk=fk;
    row.ws=r.ws;
    row.we=r.we;
    row.asin=r[1];
    row.csku=r[4];
    return row;
    
  }
  );
  
}
 function nfTotals(pr){
  return{
    lines:pr.length,units:pr.reduce((a,r)=>a+(+r[6]||0),0),wh:new Set(pr.map(r=>r.fk)).size,skus:new Set(pr.map(r=>r[2])).size
  };
  
}
 const dmy2iso=s=>{
  const m=String(s||"").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m?m[3]+"-"+pad2(m[2])+"-"+pad2(m[1]):"";
  
};
 const iso2dmy=s=>{
  const m=String(s||"").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m?m[3]+"/"+m[2]+"/"+m[1]:"";
  
};
 function nfAutoDates(u){
  if(nfTouched&&nfLastU===u+POTYPE)return;
  nfLastU=u+POTYPE;
  nfTouched=false;
  if(POTYPE==="Bulk"){
    const d=new Date(),y=d.getFullYear(),m=d.getMonth(),last=new Date(y,m+1,0).getDate();
    $("nfStart").value=y+"-"+pad2(m+1)+"-01";
    $("nfEnd").value=y+"-"+pad2(m+1)+"-"+pad2(last);
    return;
    
  }
  const pr=nfRows(u),a=pr.map(r=>dmy2iso(r.ws)).filter(Boolean).sort(),b=pr.map(r=>dmy2iso(r.we)).filter(Boolean).sort();
  $("nfStart").value=a[0]||"";
  $("nfEnd").value=b[b.length-1]||"";
  
}
 ["nfStart","nfEnd"].forEach(id=>$(id).addEventListener("input",()=>{
  nfTouched=true;
  
}
));
 // ---- New Format as PDF (jsPDF + autoTable); shows which unit (F2&F3 / Unit 3 / Unit 4 / Germany) the file is for ----
const NFIMG=new Map();
 // Ledsone DB product images (contabo storage, allows cross-origin): SKU -> image id; refreshed live with the stock
const IMGBASE="https://sin1.contabostorage.com/4ad62276cb6d4a83bfb1b8a91b839703:newom/newom/newom/img/product_images/";
 let IMGDB=Object.assign({
  
}
,{
/* [line 1745: 8933 chars of embedded seed data elided — see the original HTML] */   "12BO18":"2817","12BO48":"2819","12BO72":"2820","12IP20100":"2762","12IP2015":"2756","12IP20150":"2764","12IP20180":"2765","12IP20200":"2766","12IP20240":"2767","12IP2030":"2758","12IP20360":"2768","12IP2040":"2759","12IP20400":"2769","12IP20480":"2770","12IP20600":"2771","12IP2080":"2761","12IP67
}
);
 const imgDbUrl=k=>{
  const v=IMGDB[String(k||"").toUpperCase()];
  return v?IMGBASE+(/^\d+$/.test(v)?v+".jpg":v):"";
  
};
 // image candidates for a PDF row: every image URL known for this ASIN / Correct SKU (mapping + box details),
// https first, Amazon media first (it allows cross-origin use), small Amazon thumbs upsized
function imgCands(asin,csku){
  const A=String(asin||"").trim().toUpperCase(),C=String(csku||"").trim().toUpperCase(),out=[];
    const add=v=>{
    v=String(v||"").trim();
    if(!/^https?:\/\//i.test(v))return;
    v=v.replace(/^http:\/\//i,"https://").replace(/\._[A-Z]{2}\d+_\./,"._SL200_.");
    if(!out.includes(v))out.push(v);
    
  };
    try{
    const ai=MH.indexOf("ASIN"),ci2=MH.indexOf("Correct SKU"),gi=MH.findIndex(h=>/image/i.test(h));
    if(gi>=0)MR.forEach(r=>{
      if(String(r[ai]||"").trim().toUpperCase()===A||(C&&String(r[ci2]||"").trim().toUpperCase()===C))add(r[gi]);
      
    }
    );
    
  }
  catch(e){
    
  }
    try{
    const ai=BH.indexOf("ASIN"),ci2=BH.indexOf("Correct SKU"),gi=BH.findIndex(h=>/image/i.test(h));
    if(gi>=0)BR.forEach(r=>{
      if(String(r[ai]||"").trim().toUpperCase()===A||(C&&String(r[ci2]||"").trim().toUpperCase()===C))add(r[gi]);
      
    }
    );
    
  }
  catch(e){
    
  }
    {
    const cs=C.split("+").map(x=>x.trim()).filter(Boolean);
    if(cs.length>1){
      const mc=mainComp(cs);
      add(imgDbUrl(mc));
      const m=mc.match(/^(.*?)(\d|A)PK$/);
      if(m)add(imgDbUrl(m[1]));
      
    }
    
  }
    C.split("+").map(x=>x.trim()).filter(Boolean).forEach(x=>{
    add(imgDbUrl(x));
    const m=x.match(/^(.*?)(\d|A)PK$/);
    if(m)add(imgDbUrl(m[1]));
    
  }
  );
  add(imgDbUrl(C));
    const rk=u=>/media-amazon/.test(u)?0:/contabostorage/.test(u)?1:2;
  return out.sort((x,y)=>rk(x)-rk(y));
  
}
 function imgLoad(u){
  return new Promise(res=>{
    const im=new Image();
    im.crossOrigin="anonymous";
    const t=setTimeout(()=>res(null),6000);
      im.onload=()=>{
      clearTimeout(t);
      try{
        const c=document.createElement("canvas"),S=120,k=Math.min(S/im.width,S/im.height);
        c.width=S;
        c.height=S;
        const g=c.getContext("2d");
        g.fillStyle="#fff";
        g.fillRect(0,0,S,S);
        g.drawImage(im,(S-im.width*k)/2,(S-im.height*k)/2,im.width*k,im.height*k);
        res(c.toDataURL("image/jpeg",.85));
        
      }
      catch(e){
        res(null);
        
      }
      
    };
      im.onerror=()=>{
      clearTimeout(t);
      res(null);
      
    };
    im.src=u;
    
  }
  );
  
}
 function nfPreload(pr,ms=20000){
  const todo=[];
  const seen=new Set();
  pr.forEach(r=>{
    const k=r.asin||r[1];
    if(!k||NFIMG.has(k)||seen.has(k))return;
    seen.add(k);
    todo.push(r);
    
  }
  );
  if(!todo.length)return Promise.resolve();
    const one=async r=>{
    const k=r.asin||r[1],c=[];
    if(r[1]){
      const o=String(r[1]).trim();
      c.push(o.replace(/^http:\/\//i,"https://"));
      if(!c.includes(o))c.push(o);
      
    }
    imgCands(r.asin,r.csku).forEach(x=>{
      if(!c.includes(x))c.push(x);
      
    }
    );
    for(const u of c){
      const v=await imgLoad(u);
      if(v){
        NFIMG.set(k,v);
        return;
        
      }
      
    }
    NFIMG.set(k,null);
    
  };
    const pool=async()=>{
    while(todo.length){
      await one(todo.shift());
      
    }
    
  };
    return Promise.race([Promise.all(Array.from({
    length:8
  }
  ,pool)),new Promise(r=>setTimeout(r,ms))]);
  
}
 function nfPdf(u){
  const pr=nfRows(u),t=nfTotals(pr),mdy=v=>{
    const m=String(v||"").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m?m[2]+"/"+m[3]+"/"+m[1]:"";
    
  }
  ,sd=mdy($("nfStart").value),ed=mdy($("nfEnd").value);
    const{
    jsPDF
  }
  =window.jspdf,doc=new jsPDF({
    unit:"pt",format:"a4"
  }
  ),W=595.28,M=28,fc=curFc(),whLabel=u+(fc?" · "+fc:"");
    const ink=[31,36,48];
  doc.setTextColor(...ink);
    doc.setFont("helvetica","normal");
  doc.setFontSize(7.5);
  doc.setTextColor(110);
  doc.text(`${MARKET} ${POTYPE} PO · New Format`,M,22);
  doc.setTextColor(...ink);
    [[t.lines,"LINE ITEMS"],[t.units,"TOTAL UNITS"],[t.wh,"WH NO'S"]].forEach(([n,l],i)=>{
    const x=M+i*78;
    doc.setFont("helvetica","bold");
    doc.setFontSize(20);
    doc.text(String(n),x,52);
    doc.setFontSize(7.5);
    doc.text(l,x,64);
    
  }
  );
    // warehouse (unit) box
   const wx=262;
  doc.setFontSize(7.5);
  doc.text("WAREHOUSE",wx,36);
  doc.setFillColor(15,92,99);
  doc.roundedRect(wx,41,92,24,5,5,"F");
  doc.setTextColor(255);
  doc.setFontSize(fc?10:13);
  doc.text(whLabel,wx+46,57,{
    align:"center",maxWidth:86
  }
  );
  doc.setTextColor(...ink);
    [[sd,"START DATE",366],[ed,"END DATE",468]].forEach(([v,l,x])=>{
    doc.setFont("helvetica","bold");
    doc.setFontSize(7.5);
    doc.text(l,x,36);
    doc.setDrawColor(...ink);
    doc.setLineWidth(.8);
    doc.roundedRect(x,41,W-M-x-(x===366?106:0)>0?96:96,24,5,5,"S");
    doc.setFont("helvetica","normal");
    doc.setFontSize(9.5);
    doc.text(v||"",x+10,57);
    
  }
  );
    const body=pr.map(r=>[r[0],"",r[2],r[3],r[4],r[5],String(r[6]),""]);
    doc.autoTable({
    startY:82,margin:{
      left:M,right:M,bottom:34,top:30
    }
    ,head:[["WH\nNO","IMAGE","LINEITEM SKU","ADDRESS 1","PO ID","BARCODE","QUAN-\nTITY","BOX\nNO"]],body,theme:"grid",showHead:"everyPage",   styles:{
      font:"helvetica",fontSize:8.5,textColor:ink,lineColor:[213,216,222],lineWidth:.5,valign:"middle",cellPadding:{
        top:4,bottom:4,left:6,right:6
      }
      ,minCellHeight:42
    }
    ,   headStyles:{
      fillColor:[255,255,255],textColor:ink,fontStyle:"bold",fontSize:7.5,minCellHeight:28,valign:"middle"
    }
    ,   columnStyles:{
      0:{
        cellWidth:34,halign:"center",fontStyle:"bold",fontSize:10.5
      }
      ,1:{
        cellWidth:52
      }
      ,2:{
        fontStyle:"bold",textColor:[37,87,214]
      }
      ,3:{
        cellWidth:82
      }
      ,4:{
        cellWidth:60
      }
      ,5:{
        cellWidth:84
      }
      ,6:{
        cellWidth:42,halign:"center",fontStyle:"bold",fontSize:10.5
      }
      ,7:{
        cellWidth:56
      }
      
    }
    ,   didDrawCell:d=>{
      if(d.section==="head"){
        doc.setDrawColor(38,43,56);
        doc.setLineWidth(2.5);
        doc.line(d.cell.x,d.cell.y+d.cell.height,d.cell.x+d.cell.width,d.cell.y+d.cell.height);
        
      }
          if(d.section!=="body")return;
      const row=pr[d.row.index];
          if(row&&row.first){
        doc.setDrawColor(224,27,27);
        doc.setLineWidth(2.2);
        doc.line(d.cell.x,d.cell.y,d.cell.x+d.cell.width,d.cell.y);
        
      }
          if(d.column.index===1&&row){
        const img=NFIMG.get(row.asin||row[1]);
        let ok=false;
        if(img){
          const s=Math.min(d.cell.height-6,40);
          try{
            doc.addImage(img,"JPEG",d.cell.x+(d.cell.width-s)/2,d.cell.y+(d.cell.height-s)/2,s,s);
            ok=true;
            
          }
          catch(e){
            
          }
          
        }
         
      }
      
    }
    
  }
  );
    const N=doc.getNumberOfPages();
  for(let i=1;
  i<=N;
  i++){
    doc.setPage(i);
    doc.setFont("helvetica","normal");
    doc.setFontSize(8);
    doc.setTextColor(90);
    doc.text(`${whLabel} — New Format`,M,828);
    doc.text(`Page ${i} / ${N}`,W-M,828,{
      align:"right"
    }
    );
    
  }
    return doc.output("blob");
  
}
  function nfHtml(u){
  const pr=nfRows(u),t=nfTotals(pr),mdy=v=>{
    const m=String(v||"").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m?m[2]+"/"+m[3]+"/"+m[1]:"";
    
  }
  ,sd=mdy($("nfStart").value),ed=mdy($("nfEnd").value);
    const body=pr.map(r=>`<tr${r.first?' class="whstart"':""}><td class="wh">${esc(r[0])}</td><td class="im">${(()=>{const c=[];if(r[1])c.push(String(r[1]).trim());imgCands(r.asin,r.csku).forEach(x=>{if(!c.includes(x))c.push(x);});return c.length?`<img src="${esc(c[0])}" data-alt="${esc(c.slice(1).join("|"))}" alt="" onerror="var a=(this.dataset.alt||'').split('|').filter(Boolean);if(a.length){this.dataset.alt=a.slice(1).join('|');this.src=a[0];}else{this.remove();}">`:"";})()}</td><td class="sku">${esc(r[2])}</td><td>${esc(r[3])}</td><td>${esc(r[4])}</td><td>${esc(r[5])}</td><td class="q">${r[6]}</td><td class="box" style="height:${(q=>q>30?8*22:q>12?6*22:q>7?4*22:50)(+r[6]||0)}px"></td></tr>`).join("");
    return`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Packlist - ${esc(u)}</title><style>
@page{size:A4;margin:14mm 10mm 14mm}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font:9pt "Segoe UI",Arial,Helvetica,sans-serif;color:#1f2430;margin:0 auto;max-width:760px;padding:0 8px}@media print{body{max-width:none;padding:0}}
.top{display:flex;justify-content:space-between;align-items:flex-start;margin:0 0 22px}
.stats{display:flex;gap:40px;align-items:flex-end}.unitbox{border:2px solid #1f2430;border-radius:8px;padding:6px 14px}.unitbox b{white-space:nowrap}.stats b{display:block;font:900 19.5pt "Segoe UI Black","Segoe UI",Arial,sans-serif;line-height:1.1}.stats span{font:700 8.2pt "Segoe UI",Arial,sans-serif;letter-spacing:.06em}
.dates{display:flex;gap:22px}.dates div{font:700 7.9pt "Segoe UI",Arial,sans-serif;letter-spacing:.06em}.dates span{display:block;border:1px solid #1f2430;border-radius:7px;padding:7px 14px;font:400 9.7pt "Segoe UI",Arial,sans-serif;letter-spacing:.02em;margin-top:6px;width:186px}
table{width:100%;border-collapse:collapse}thead{display:table-header-group}
th{font:900 7.9pt "Segoe UI Black","Segoe UI",Arial,sans-serif;text-transform:uppercase;text-align:left;padding:12px 10px;border-bottom:4px solid #262b38;border-left:1px solid #d5d8de;vertical-align:middle}th:first-child{border-left:0;text-align:center}
th.qh{width:52px;text-align:center}th.bh{width:120px;min-width:120px;text-align:center}
td{padding:6px 10px;border-bottom:1px solid #d5d8de;border-left:1px solid #d5d8de;vertical-align:middle;height:50px}td:first-child{border-left:0}
tr{break-inside:avoid}tr.whstart td{border-top:3px solid #e01b1b}
.wh{font:700 10.5pt "Segoe UI",Arial,sans-serif;text-align:center;width:44px}.sku{font:600 9pt "Segoe UI",Arial,sans-serif;color:#2557d6;width:190px;max-width:190px;overflow-wrap:anywhere}th:nth-child(3){width:190px}.q{text-align:center;font:700 10.5pt "Segoe UI",Arial,sans-serif}
.im{width:76px}.im img{width:48px;height:48px;object-fit:contain;display:block}
</style></head><body><div class="top"><div class="stats"><div><b>${t.lines}</b><span>LINE ITEMS</span></div><div><b>${t.units}</b><span>TOTAL UNITS</span></div><div><b>${t.wh}</b><span>WH NO'S</span></div><div class="unitbox"><b>${esc(u)}</b><span>WAREHOUSE</span></div></div>
<div class="dates"><div>START DATE<span>${sd||"&nbsp;"}</span></div><div>END DATE<span>${ed||"&nbsp;"}</span></div></div></div>
<table><thead><tr><th>WH<br>NO</th><th>Image</th><th>Lineitem SKU</th><th>Address 1</th><th>PO ID</th><th>Barcode</th><th class="qh">Qua<br>ntit<br>y</th><th class="bh">Box<br>No</th></tr></thead><tbody>${body}</tbody></table></body></html>`;
  
}
  // lines for a unit, grouped by Amazon FC (first-appearance order) so Packlist, Barcode and New Format share one order
let FCF=null;
 function curFc(){
  return FCF!==null?FCF:(POTYPE==="Bulk"&&$("splFc").value!=="*"?$("splFc").value:"");
  
}
 function withFc(fc,fn){
  const o=FCF;
  FCF=fc;
  try{
    return fn()
  }
  finally{
    FCF=o
  }
  
}
 // Bulk PO (UK) only: merged units — lines of several units together, files warehouse-wise
const MERGES={
  "F2&F3 + Unit 3":["F2&F3","Unit 3"],"F2&F3 + Unit 3 + Unit 4":["F2&F3","Unit 3","Unit 4"]
};
const MERGEU="F2&F3 + Unit 3";
 const unitMatch=(v,u)=>MERGES[u]?MERGES[u].includes(v):v===u;
 function ensureMerge(){
  const on=POTYPE==="Bulk"&&MARKET==="UK",un=$("sUnit"),sep=un.querySelector(".navsep"),sel=$("splU"),dl=(document.querySelector("#splWrap button[data-u]")||{
    
  }
  ).parentElement;
    Object.keys(MERGES).forEach(mu=>{
    let b=[...un.querySelectorAll("button[data-u]")].find(x=>x.dataset.u===mu);
       if(on&&!b){
      b=document.createElement("button");
      b.setAttribute("role","tab");
      b.setAttribute("aria-selected","false");
      b.dataset.u=mu;
      b.className="st-merge";
      b.innerHTML=esc(mu)+" <b></b>";
      un.insertBefore(b,sep);
          const o=document.createElement("option");
      o.textContent=mu;
      sel.appendChild(o);
          if(dl){
        const d=document.createElement("button");
        d.className="dlb";
        d.type="button";
        d.dataset.u=mu;
        d.textContent="Download "+mu+" CSV";
        const z=document.getElementById("allZip");
        dl.insertBefore(d,z&&z.parentElement===dl?z:null);
        
      }
      
    }
       if(!on&&b){
      b.remove();
      [...sel.options].forEach(o=>{
        if(o.value===mu)o.remove();
        
      }
      );
      if(dl)[...dl.querySelectorAll("button[data-u]")].filter(x=>x.dataset.u===mu).forEach(x=>x.remove());
      try{
        if(UNIT===mu){
          UNIT="";
          sView="Lines";
          
        }
        
      }
      catch(e){
        
      }
      
    }
    
  }
  );
  
}
 function fcsOf(u){
  const po=$("sPO").value,m=new Map();
  srows().filter(r=>r[4]&&unitMatch(r[12],u)&&r.send>0&&(!po||r[0]===po)&&(!$("sFcF").value||fcCode(r.fc)===$("sFcF").value)).forEach(r=>{
    const k=fcCode(r.fc);
    if(!m.has(k))m.set(k,{
      name:r.fc,n:0
    }
    );
    m.get(k).n++;
    
  }
  );
  fcsOf.info=m;
  return[...m.keys()];
  
}
 function unitLines(u,po,allFc){
  const g=new Map(),fc=curFc();
  srows().filter(r=>r[4]&&unitMatch(r[12],u)&&r.send>0&&(!po||r[0]===po)&&(allFc||(!$("sFcF").value||fcCode(r.fc)===$("sFcF").value))&&(!fc||fcCode(r.fc)===fc)).forEach(r=>{
    const k=fcCode(r.fc);
    if(!g.has(k))g.set(k,[]);
    g.get(k).push(r);
    
  }
  );
  if(POTYPE==="Bulk")g.forEach(v=>v.sort((x,y)=>String(y[4]).localeCompare(String(x[4]))));
  return[...g.values()].flat();
  
}
 const fcCode=fc=>String(fc||"").split(" - ")[0].trim().toUpperCase();
 function plRows(u){
  const po=$("sPO").value;
  return unitLines(u,po).map(r=>{
    const i=r.fc.indexOf(",");
    return[r[0],r[2],r[4],r.send,i<0?r.fc:r.fc.slice(0,i).trim(),i<0?"":r.fc.slice(i+1).trim()];
    
  }
  );
  
}
 let OVR={
  
};
try{
  OVR=JSON.parse(localStorage.getItem("vd-wh-ovr")||"{}")||{
    
  }
  
}
catch(e){
  
}
 for(const k in OVR)if(OVR[k]==="Unit 5")OVR[k]="F2&F3";
 const saveOvr=()=>{
  try{
    localStorage.setItem("vd-wh-ovr",JSON.stringify(OVR))
  }
  catch(e){
    
  }
  
};
 const STOCK0={
  "at": "21 Oct 2026 (snapshot)", "map": {
/* [line 2219: 10280 chars of embedded seed data elided — see the original HTML] */     "CL2RWH5PK": [0, 50, 0, 0], "RWWPSY10100YE": [88, 0, 2, 0], "LSBS160OR": [0, 81, 1, 0], "WCRNBM": [0, -25, 0, 0], "LHC1E27WH": [6, 399, 800, 333], "LHCTORO": [0, 238, 0, 0], "SPSDP2YB2PK": [0, 0, 9, 0], "LSHQ180BC": [10, 45, 0, 0], "PCTL3203WH": [947, 0, 0, 0], "LHCTOCO": [0, 187, 0, 0], "RWWPSY
  }
  
};
let STK=Object.assign({
  
}
,STOCK0.map),STKAT=STOCK0.at;
 let SHEAD=["PO","ASIN","External ID","Model Number","Correct SKU","Expected Quantity","Unit Cost","Currency code","Stock SKU","F2&F3","Unit 3","Unit 4","Warehouse","30d Sales","MOS after","Send Qty"];
 const pkN=x=>x==="A"?10:+x;
let STKLIVE=false;
 function stockOf(sku){
  const s=String(sku).toUpperCase().trim(),m=s.match(/^(.*?)(\d|A)PK$/);
    // packs (2PK, 3PK, APK…) are made from the single SKU, so use its stock in pieces; only WCB / CL / CNP packs are stocked as their own SKU
   if(m&&STK[m[1]]&&!/^(WCB|CL2R|CL2T|CL3R|CL3T|CNP)/.test(s))return{
    sku:m[1],n:pkN(m[2]),q:STK[m[1]]
  };
    if(STK[s])return{
    sku:s,n:1,q:STK[s]
  };
  if(m&&STK[m[1]])return{
    sku:m[1],n:pkN(m[2]),q:STK[m[1]]
  };
  return null;
  
}
 function mainComp(cs){
  return cs.find(c=>/^LS/i.test(c))||cs.find(c=>/^WC/i.test(c))||cs[0];
  
}
 const isSpecial=s=>/^(WCB|CL2R|CL2T|CL3R|CL3T|CNP)/i.test(s);
 // Low stock rule (UK): a warehouse is used only if the stock SKU has at least LOWSTK.min pieces there
let LOWSTK=(()=>{
  try{
    return Object.assign({
      on:true,min:50
    }
    ,JSON.parse(localStorage.getItem("vd-lowstk")||"{}"))
  }
  catch(e){
    return{
      on:true,min:50
    }
    
  }
  
}
)();
 const isOutStatus=v=>v==="No stock"||v==="No stock record"||v==="Stock not loaded"||/^(Cut|Low stock|Expected 0)/.test(String(v||""));
 function stockInfo(correct){
  const cs=String(correct||"").split("+").map(x=>x.trim()).filter(Boolean);
  if(!cs.length)return{
    stockSku:"",q:["","",""],wh:"",tip:""
  };
    const main=mainComp(cs),st=stockOf(main);
  let wh;
    if(!st)wh=STKLIVE?"No stock record":"Stock not loaded";
  else if(MARKET==="DE"){
    wh=st.q.reduce((a,v)=>a+Math.max(0,+v||0),0)>0?"Germany":"No stock";
    
  }
  else{
    const[u5,u3,u4,u18]=st.q,sp=isSpecial(st.sku),mn=LOWSTK.on?LOWSTK.min:1,ok=v=>(+v||0)>=mn,anyPos=(sp?[u5,u3,u18]:[u5,u3,u4,u18]).some(v=>(+v||0)>0),none=LOWSTK.on&&anyPos?"Low stock (<"+LOWSTK.min+")":"No stock";
       // WCB / CL / CNP: Unit 4 is ignored (F2&F3 → Unit 3). Unit 18 is last priority and its stock is assigned to F2&F3.
      // a warehouse is used only if the main product has enough stock there AND every other combo part has stock in that same warehouse
      const others=cs.filter(c=>c!==main).map(stockOf),partsOk=i=>others.every(o=>o&&(+o.q[i]||0)>0),okW=i=>ok(st.q[i])&&partsOk(i);
       wh=okW(0)?"F2&F3":okW(1)?"Unit 3":(!sp&&okW(2))?"Unit 4":ok(u18)?"F2&F3":(others.length&&[0,1,2].some(i=>ok(st.q[i])))?"Low stock (combo parts)":none;
    
  }
    const tip=cs.map(c=>{
    const x=stockOf(c);
    const L=(MKS[MARKET]||MKS.UK).cols;
    return c+": "+(x?`${L[0]} ${x.q[0]} / ${L[1]} ${x.q[1]} / ${L[2]} ${x.q[2]}`+(x.n>1?` (pieces of ${x.sku}, pack of ${x.n})`:""):"no stock record");
    
  }
  ).join("\n");
    return{
    stockSku:st?(st.sku+(st.n>1?" ×"+st.n:"")):main,q:st?st.q.slice(0,3):["","",""],wh,tip
  };
  
}
 function needSkus(){
  const set=new Set();
  srows().forEach(r=>String(r[4]).split("+").forEach(c=>{
    c=c.trim().toUpperCase();
    if(!c)return;
    set.add(c);
    const m=c.match(/^(.*?)(\d|A)PK$/);
    if(m)set.add(m[1]);
    
  }
  ));
  return[...set].filter(x=>/^[A-Z0-9_\-]+$/.test(x));
  
}
 function smap(){
  const a=MH.indexOf("ASIN"),c=MH.indexOf("Correct SKU"),g=MH.findIndex(h=>/image/i.test(h)),m=new Map();
  m.img=new Map();
  MR.forEach(r=>{
    const k=(r[a]||"").trim();
    if(k&&!m.has(k)&&(r[c]||"").trim())m.set(k,r[c].trim());
    if(k&&g>=0&&!m.img.has(k)&&/^https?:/.test((r[g]||"").trim()))m.img.set(k,r[g].trim());
    
  }
  );
  return m;
  
}
 // ---- Month of Supply (MOS) cut ----
const SALES0={
  "at": "seller UK+DE to 09 Oct 2026, vendor UK 06 Sep\u201305 Oct 2026 (snapshot)", "seller": {
    "12IP67250": 2, "CBFF200BM": 5, "CBSF100": 8, "CBSF110": 1, "CCBKNWE12": 11, "CCBKNWE18": 24, "CCBKNWE7": 12, "CENU19150BM": 32, "CENU19150WH": 16, "CENU25200WH": 11, "CENU46450BM": 1, "CERU36150GR": 9, "CL2RBM": 4, "CL2RBM5PK": 1, "CL2RGY": 9, "CL2RGY5PK": 1, "CL2TBM": 19, "CL2TBMAPK": 2, "CL2TCR": 15, "CL2TCR5PK": 1, "CL2TGD": 28, "CL2TGD5PK": 1, "CL2TGL": 3, "CL3RBD": 3, "CL3RBD5PK": 1, "CL3RBM": 12, "CL3RBM5PK": 1, "CL3RBR": 4, "CL3RBR5PK": 1, "CL3RGL": 9, "CL3RHE5PK": 4, "CL3RWH5PK": 1, "CL3TAG5PK": 2, "CL3TBK": 11, "CL3TBK5PK": 3, "CL3TBM": 54, "CL3TBMAPK": 1, "CL3TBRAPK": 2, "CL3TGD": 3, "CL3TGD5PK": 15, "CL3TGDAPK": 3, "CL3TGL": 38, "CL3TGL5PK": 16, "CL3TGLAPK": 5, "CL3THE": 11, "CL3THEAPK": 1, "CL3TWHAPK": 2, "CNP1000CO": 11, "CO332AGY": 100, "CODH632AGY": 8, "CRFF100BM": 4, "CRFF100CH": 8, "CRFF100CO": 10, "CRFF100YB": 23, "CRFF105GB": 6, "CRFF108BM": 37, "CRFF75BA": 6, "CRFF75GB": 1, "CRFF75WH": 4, "CRSF100BC": 39, "CRSF100BM": 639, "CRSF100CH": 128, "CRSF100RO": 14, "CRSF100SN": 13, "CRSF100WH": 44, "CRSF1202BM": 107, "CRSF2003BM": 89, "HRE2738WH": 60, "ICST64E27": 1102, "LDCWA55B225": 29, "LDMG125B228": 50, "LDMG125E278": 132, "LDMG95B228": 121, "LDMG95E278": 88, "LDMST64B228": 195, "LDMST64E274": 178, "LDMST64E278": 184, "LDMT45E274": 97, "LDSG125E274": 39, "LDSG95DIE274": 240, "LDSSTRE274": 25, "LDST185E274": 105, "LHC3E27WH": 7, "LHC5E27WH": 35, "LHNSE27BM": 79, "LHNSE27CH": 5, "LHNSE27CO": 58, "LHNSE27YB": 236, "LHPVHRE27WH": 11, "LHSHE27BA": 11, "LHXWPE27PPWH": 2, "LSBS160GR": 15, "LSCP150GR": 5, "LSCP150GY": 1, "LSCY210BG": 227, "LSCY290BB": 19, "LSCY290BC": 93, "LSCY290BI": 92, "LSCY290BM": 179, "LSCY290BS": 29, "LSCY290BU": 49, "LSCY290CB": 41, "LSCY290CH": 24, "LSCY290CY": 17, "LSCY290GB": 63, "LSCY290GC": 4, "LSCY290GR": 38, "LSCY290GY": 93, "LSCY290NB": 45, "LSCY290OR": 60, "LSCY290RE": 54, "LSCY290RO": 39, "LSCY290RR": 19, "LSCY290SN": 31, "LSCY290WH": 108, "LSCY290YB": 51, "LSCY290YE": 37, "LSDO210BG": 84, "LSDO210BI": 25, "LSDO210OR": 7, "LSDO210WH": 8, "LSDO400BI": 4, "LSFT220BC": 91, "LSFT220BG": 239, "LSFT220BU": 2, "LSFT220GR": 69, "LSFT220NB": 10, "LSFT220SN": 11, "LSFT220YE": 18, "LSGL1275CL": 19, "LSGLFP245BR": 3, "LSHH240BM": 2, "LSHM400HE": 61, "LSMCSPFLMC": 9, "LSMS320BG": 48, "LSMS320BI": 80, "LSMS320BU": 15, "LSMS320GR": 83, "LSMS320GY": 63, "LSMS320WH": 60, "LSMS320YE": 34, "LSOL180BC": 40, "LSOL180BM": 33, "LSOL180RR": 3, "LSRP260CO": 14, "LSSS300BI": 15, "LSSS300GY": 4, "LSSS300RE": 3, "LSSS300RR": 1, "LSSS300YE": 3, "LSTF400GY": 6, "LSTF40BC": 5, "PHCH1BMRBM": 159, "PHCH1PBRBC": 10, "PHDH1HETHE": 8, "PHMU1PBRGS": 4, "PHRB1PBR40BM": 64, "PHRYWP2RBM": 103, "PHSF1AGTGB": 15, "PHSF1BMTBM": 10, "PHSF1BRTCO": 12, "PHSF1BWTSN": 4, "PHSF1GDTYB": 10, "PHSF2BMRBM": 6, "PHSF2BMRBY": 1, "PHSF2BMRYB": 5, "PHSF2GDTFG": 20, "PHUP1PCRCH": 3, "PLHABC": 7, "PLHARR": 2, "PLTTBC": 15, "PSDS4BMRBM": 26, "PSDS4BMRBW": 2, "PSDS4BMRGD": 5, "RPM40BM": 30, "RPM40WH": 324, "RPR44WH": 3207, "RWGS1342WH": 1, "RWT6100YE": 10, "RWT680YE": 2, "RWWPSY0640YE": 14, "RWWPSY0660YE": 51, "RWWPSY1060YE": 1, "RWWPSY10GY": 15, "RWWPSYBF50GY": 10, "SCRN70BM": 1008, "SCRN70YB": 164, "SPPGUK3PWH": 10, "SPSDP2BM": 80, "SPSDP2SN": 34, "SPSDP2YB": 45, "SPSDP3BM": 19, "SPSDP3WH": 32, "SPSDP3YB": 18, "SPWL43BM": 7, "STKP48EBR": 15, "TPOSBDBM": 217, "TSLCQA10WH": 5, "TSTLRULRB": 1, "TSTS10WH": 6, "TSTS20WH": 6, "WCB1BC": 1, "WCB1BM": 19, "WCB1WH": 1, "WCB2BM": 12, "WCB3BM": 22, "WCB4BM": 2, "WCB4BS": 5, "WCB6BC": 84, "WCB6BM": 78, "WCB7BS": 28, "WCDCBM": 179, "WCDTRO": 24, "WCVCWH": 12, "WCWDBM": 19, "WCWDRO": 13, "WJB2": 44, "WSFS1BMYB": 42
  }
  , "vendor": {
/* [line 2333: 11539 chars of embedded seed data elided — see the original HTML] */     "B0F1CX6BYH": 1, "B0D28X8ZF9": 19, "B09JM3PHR3": 103, "B0D4YG1QFJ": 14, "B0BWTX1RJ6": 1, "B07VXWJ5WY": 3, "B07L8HQG6Y": 3, "B0CVNBMF4G": 29, "B0GP7M293K": 2, "B08B1MTXM9": 1, "B0F28ZSNQ7": 43, "B0GR8KYJPZ": 1, "B0CVL5MYFT": 4, "B0F48K71QB": 3, "B0CNPZ99QB": 5, "B095PVFF8B": 2, "B0CMX4P499": 10, 
  }
  
};
let SALES={
  at:SALES0.at,seller:Object.assign({
    
  }
  ,SALES0.seller),vendor:Object.assign({
    
  }
  ,SALES0.vendor)
};
 // ---- Market stock setup: UK = F2&F3 / Unit 3 / Unit 4 (+ Unit 18); DE = German warehouses as one "Germany" stock ----
const STOCK_DE0={
  "at": "13 Oct 2026 (snapshot)", "map": {
/* [line 2349: 8850 chars of embedded seed data elided — see the original HTML] */     "WCB7BB": [0, 68, 0, 0], "LSCY290SN": [0, 176, 0, 0], "LSWE315WH": [0, -3, 0, 0], "LHDHE27CO": [0, 1, 0, 0], "LHTHE27CO": [0, 19, 0, 0], "LHTHE27YB": [0, 3, 0, 0], "CBSF95": [0, -40, 9945, 0], "CBSF100": [0, -11, 200, 0], "CBSF105": [0, 0, 1006, 0], "CBSF110": [0, 0, 911, 0], "CBSF115": [0, 48, 
  }
  
}
,SALES_DE0={
  "at": "seller DE to 13 Oct 2026 (snapshot)", "seller": {
/* [line 2355: 4563 chars of embedded seed data elided — see the original HTML] */     "12IP2024": 4, "12IP2030": 1, "12IP2040": 4, "12IP6710": 6, "12IP67100": 1, "12MIP20250": 2, "5IP20100": 1, "5IP2030": 2, "5IP2050": 1, "BC3W80": 1, "CBFF140BM": 5, "CBSF100": 4, "CBSF105": 1, "CBSF115": 2, "CBSF175": 1, "CBSF195": 1, "CBSF295": 2, "CBSF40": 1, "CBSF60": 3, "CBSF65": 2, "CBSF70"
  }
  
};
 const MKS={
  UK:{
    units:["F2&F3","Unit 3","Unit 4"],cols:["F2&F3","Unit 3","Unit 4"],wh:[33,1,8,6],mk:"'23','10'",vendor:true
  }
  ,  DE:{
    units:["Germany"],cols:["Duisburg","Trossingen S","Trossingen K"],wh:[5,7,10,-1],mk:"'10'",vendor:false
  }
  
};
 let MK_CUR=null;
 function mkSwitch(){
  const m=MKS[MARKET]?MARKET:"UK";
  if(MK_CUR===m)return;
    if(MK_CUR){
    Object.assign(MKS[MK_CUR],{
      stk:STK,at:STKAT,live:STKLIVE,sales:SALES
    }
    );
    
  }
    const c=MKS[m];
  if(!c.stk){
    if(m==="DE"){
      c.stk=Object.assign({
        
      }
      ,STOCK_DE0.map);
      c.at=STOCK_DE0.at;
      c.live=false;
      c.sales={
        at:SALES_DE0.at,seller:Object.assign({
          
        }
        ,SALES_DE0.seller),vendor:{
          
        }
        
      };
      
    }
    else{
      c.stk=Object.assign({
        
      }
      ,STOCK0.map);
      c.at=STOCK0.at;
      c.live=false;
      c.sales={
        at:SALES0.at,seller:Object.assign({
          
        }
        ,SALES0.seller),vendor:Object.assign({
          
        }
        ,SALES0.vendor)
      };
      
    }
    
  }
    STK=c.stk;
  STKAT=c.at;
  STKLIVE=c.live;
  SALES=c.sales;
  MK_CUR=m;
    PLU.length=0;
  c.units.forEach(u=>PLU.push(u));
  SHEAD.splice(9,3,...c.cols);
    document.querySelectorAll("th.stc").forEach((th,i)=>th.textContent=c.cols[i]);
    const un=$("sUnit"),sep=un.querySelector(".navsep");
  un.querySelectorAll("button[data-u]").forEach(b=>{
    if(b.dataset.u!=="BoxSum"&&b.dataset.u!=="NoStock")b.remove();
    
  }
  );
    c.units.slice().reverse().forEach(u=>{
    const b=document.createElement("button");
    b.setAttribute("role","tab");
    b.setAttribute("aria-selected","false");
    b.dataset.u=u;
    b.innerHTML=esc(u)+" <b></b>";
    un.insertBefore(b,un.firstChild);
    
  }
  );
    $("splU").innerHTML=c.units.map(u=>`<option>${esc(u)}</option>`).join("");
    const dl=document.querySelector("#splWrap button[data-u]").parentElement;
  dl.querySelectorAll("button[data-u]").forEach(b=>b.remove());
    c.units.slice().reverse().forEach(u=>{
    const b=document.createElement("button");
    b.className="dlb";
    b.type="button";
    b.dataset.u=u;
    b.textContent="Download "+u+" CSV";
    dl.insertBefore(b,dl.firstChild);
    
  }
  );
    try{
    UNIT="";
    sView="Lines";
    
  }
  catch(e){
    
  }
  
}
  let MOSC=(()=>{
  try{
    return Object.assign({
      on:false,months:2
    }
    ,JSON.parse(localStorage.getItem("vd-mos2")||"{}"))
  }
  catch(e){
    return{
      on:false,months:2
    }
    
  }
  
}
)();
 const saveMos=()=>{
  try{
    localStorage.setItem("vd-mos2",JSON.stringify(MOSC))
  }
  catch(e){
    
  }
  
};
 function compPieces(cs){
  return String(cs||"").split("+").map(c=>c.trim().toUpperCase()).filter(Boolean).map(c=>{
    if(STK[c])return{
      sku:c,n:1
    };
    const m=c.match(/^(.*?)(\d|A)PK$/);
    return m?{
      sku:m[1],n:pkN(m[2])
    }
    :{
      sku:c,n:1
    };
    
  }
  );
  
}
 function sales30(m){
  const S=Object.assign({
    
  }
  ,SALES.seller);
  for(const[a,u]of Object.entries(SALES.vendor)){
    const cs=m.get(a);
    if(!cs)continue;
    compPieces(cs).forEach(p=>{
      S[p.sku]=(S[p.sku]||0)+u*p.n;
      
    }
    );
    
  }
  return S;
  
}
 // manual Send Qty per line (PO|ASIN); default Send Qty = Expected Quantity from the Edit Line sheet
let QOVR=(()=>{
  try{
    return JSON.parse(localStorage.getItem("vd-qty-ovr")||"{}")||{
      
    }
    
  }
  catch(e){
    return{
      
    }
    
  }
  
}
)();
const saveQ=()=>{
  try{
    localStorage.setItem("vd-qty-ovr",JSON.stringify(QOVR))
  }
  catch(e){
    
  }
  
};
 function mosApply(rows,m){
  const S=sales30(m),pool={
    
  };
    rows.forEach(r=>{
    const qty=+r[5]||0;
    r.send=0;
    r.sales="";
    r.mos="";
    r.cut=false;
       if(!r[4]||!PLU.includes(r[12]))return;
       const st=stockOf(mainComp(String(r[4]).split("+").map(x=>x.trim()).filter(Boolean)));
       const qk=r.key,mq=qk in QOVR?Math.max(0,Math.min(qty,+QOVR[qk]||0)):null;
    r.qman=mq!==null;
       if(!st){
      r.send=mq!==null?mq:qty;
      r.cut=r.send<qty;
      if(r.send===0){
        r.unitWas=r[12];
        r[12]=qty>0?"Cut (manual)":"Expected 0";
        
      }
      return;
      
    }
       const k=st.sku,s=S[k]||0;
    r.sales=s;
    r.mosSku=k;
       if(!pool[k]){
      const tot=st.q.reduce((a,v)=>a+Math.max(0,+v||0),0);
      pool[k]={
        tot,used:0,left:MOSC.on?tot-Math.ceil(MOSC.months*s):tot,s
      };
      
    }
       const p=pool[k],wi=PLU.indexOf(r[12]),whStk=wi>=0&&MARKET!=="DE"?Math.max(0,+st.q[wi]||0):p.tot;
       // manual warehouse choice: skip MOS / low-stock cut, send the PO qty as far as that warehouse's stock allows
      const send=mq!==null?mq:(!MOSC.on||r.manual)?qty:Math.max(0,Math.min(qty,Math.floor(p.left/st.n)));
    p.left-=send*st.n;
    p.used+=send*st.n;
    r.send=send;
    r.cut=send<qty;
    r.pool=p;
    if(send===0){
      r.unitWas=r[12];
      r[12]=qty===0?"Expected 0":mq!==null?"Cut (manual)":"Cut (MOS / stock)";
      
    }
    
  }
  );
    rows.forEach(r=>{
    if(r.pool){
      r.mos=r.pool.s>0?((r.pool.tot-r.pool.used)/r.pool.s).toFixed(1):"∞";
      delete r.pool;
      
    }
    
  }
  );
  
}
  // image fallback: Box Details image by ASIN, then by Correct SKU
let BXIMG=null,BXIMGN=-1;
function boxImg(asin,cs){
  try{
    if(BXIMGN!==BR.length){
      BXIMGN=BR.length;
      BXIMG={
        a:new Map(),s:new Map()
      };
      const ai=BH.indexOf("ASIN"),si=BH.indexOf("Correct SKU"),ii=BH.findIndex(h=>/image/i.test(h));
      if(ii>=0)BR.forEach(r=>{
        const u=String(r[ii]||"").trim();
        if(!/^https?:/.test(u))return;
        const a=String(r[ai]||"").trim().toUpperCase(),k=String(r[si]||"").trim().toUpperCase();
        if(a&&!BXIMG.a.has(a))BXIMG.a.set(a,u);
        if(k&&!BXIMG.s.has(k))BXIMG.s.set(k,u);
        
      }
      );
      
    }
      return BXIMG.a.get(String(asin||"").trim().toUpperCase())||BXIMG.s.get(String(cs||"").trim().toUpperCase())||"";
    
  }
  catch(e){
    return"";
    
  }
  
}
 function srows(){
  if(!H.length)return[];
  const m=smap(),ix=["PO","ASIN","External ID","Model Number"].map(ci);
    const OUT=R.map(r=>{
    const v=ix.map(i=>r[i]??"");
    const cs=m.get(v[1].trim())||"",si=stockInfo(cs);
    const row=v.concat([cs],["Expected Quantity","Unit Cost","Currency code"].map(n=>{
      const i=ci(n);
      return i<0?"":(r[i]??"")
    }
    ),[si.stockSku],si.q,[cs?si.wh:""]);
    row.tip=si.tip;
    row.fc=(r[ci("Warehouse")]??"").trim();
    row.vendor=r[ci("Vendor")]??"";
    row.img=m.img.get(v[1].trim())||boxImg(v[1],cs);
    row.ws=r[ci("Window start")]??"";
    row.we=r[ci("Window end")]??"";
    row.qr=r[ci("Quantity Requested")]??"";
    row.key=v[0]+"|"+v[1];
    row.auto=row[12];
    if(cs&&OVR[row.key]){
      row[12]=OVR[row.key];
      row.manual=true;
      
    }
    if(cs&&FCCUT.has(row.fc)&&!row.manual){
      row[12]="Cut (low value)";
      row.fcCut=true;
      
    }
    return row;
    
  }
  );
  mosApply(OUT,m);
  return OUT;
  
}
 function sfiltered(){
  const q=$("sq").value.trim().toLowerCase(),po=$("sPO").value;
    const wh=sWhT;
  return srows().filter(r=>(!po||r[0]===po)&&(!$("sFcF").value||fcCode(r.fc)===$("sFcF").value)&&(wh==="No stock"?(isOutStatus(r[12])||!r[4]):unitMatch(r[12],wh))&&(!sSt||(sSt==="ok")===!!r[4])&&(!q||r.join(" ").toLowerCase().includes(q))).sort((a,b)=>String(a[4]||"\uffff").localeCompare(String(b[4]||"\uffff"))||String(a[0]).localeCompare(String(b[0])));
  
}
 window.srender=function(){
  const all=srows(),pos=[...new Set(all.map(r=>r[0]))].sort(),cur=$("sPO").value;
    $("sPO").innerHTML=`<option value="">All POs (${pos.length})</option>`+pos.map(x=>`<option${x===cur?" selected":""}>${esc(x)}</option>`).join("");
  {
    const fm=new Map();
    all.forEach(r=>{
      if(r.fc){
        const k=fcCode(r.fc);
        if(!fm.has(k))fm.set(k,r.fc.split(",")[0].trim());
        
      }
      
    }
    );
    const wn=new Map(Object.entries(whMap()));
    const fk=[...fm.keys()].sort((x,y)=>(wn.get(x)||999)-(wn.get(y)||999)),fcur=$("sFcF").value;
    $("sFcF").innerHTML=`<option value="">All Amazon warehouses (${fk.length})</option>`+fk.map(k=>`<option value="${esc(k)}"${k===fcur?" selected":""}>WH ${pad2(wn.get(k)||0)} — ${esc(fm.get(k))}</option>`).join("");
    
  }
    const rows=sfiltered(),miss=all.filter(r=>!r[4]).length;
    $("scount").textContent=`${sWhT==="No stock"?"Out of stock (all units)":sWhT}: showing ${rows.length} lines — ${rows.reduce((a,r)=>a+(+r[5]||0),0).toLocaleString()} units expected — ${rows.reduce((a,r)=>a+(+r.send||0),0).toLocaleString()} to send (${rows.filter(r=>r.cut).length} lines cut by stock / MOS${(z=>z?` — ${z} of them cut to 0, so not in Packlist / Barcode / Transfer / New Format`:"")(rows.filter(r=>r[4]&&PLU.includes(r[12])&&!(r.send>0)).length)})`;
    $("sUnit").querySelectorAll("button").forEach(b=>{
    b.querySelector("b").textContent=b.dataset.u==="NoStock"?all.filter(r=>isOutStatus(r[12])||!r[4]).length:b.dataset.u==="BoxSum"?(()=>{
      const k=BSALL;
      BSALL=true;
      const n=boxSumData().L.length;
      BSALL=k;
      return n;
      
    }
    )():all.filter(r=>unitMatch(r[12],b.dataset.u)).length;
    
  }
  );
    $("sWh").querySelectorAll("button").forEach(b=>{
    const v=b.dataset.v;
    b.querySelector("b").textContent=v==="Lines"?all.filter(r=>r[12]===UNIT).length:v==="BoxSum"?boxSumData().L.length:v==="OtherPL"?opRows(UNIT).length:v==="NewFormat"?nfRows(UNIT).length:v==="Barcode"?bcRows(UNIT).length:(v==="Packlist"||v==="Transfer")?all.filter(r=>r[4]&&r[12]===UNIT&&r.send>0).length:all.filter(r=>v==="No stock"?(isOutStatus(r[12])||!r[4]):r[12]===v).length;
    
  }
  );
    const nostk=all.filter(r=>r[12]==="No stock record").length,notl=all.filter(r=>r[12]==="Stock not loaded").length;
  $("sRef").classList.toggle("urgent",notl>0||!!REFMSG);
  $("sstk").classList.toggle("warn",notl>0||!!REFMSG);
  $("sstk").textContent=(FCCUT.size?`✂ Cut warehouses (removed from F2&F3, Unit 3, Unit 4): ${[...FCCUT].map(x=>x.split(" - ")[0]).join(", ")}. `:"")+(REFMSG?"⚠ "+REFMSG+" ":"")+(notl?`⚠ ${notl} lines: stock not loaded for these SKUs. `:"")+`Stock as of ${STKAT} · Sales: ${SALES.at}`+(MOSC.on?` · MOS cut ON (keep ${MOSC.months} months)`:" · MOS cut OFF")+(nostk?` — ${nostk} lines have no stock record`:"")+". "+(MARKET==="DE"?"DE stock = Duisburg + Trossingen S + Trossingen K together.":"Warehouse priority: F2&F3 → Unit 3 → Unit 4 (combo uses the lamp shade main product; WCB / CL / CNP skip Unit 4; Unit 18-only stock goes to F2&F3).")+"";
    $("sWh").hidden=!UNIT||UNIT==="BoxSum"||UNIT==="NoStock";
  if(!UNIT){
    ["boxWrap","splWrap","stblWrap","sstk"].forEach(id=>$(id).hidden=true);
    $("scount").textContent="Select F2&F3, Unit 3 or Unit 4 to see its Lines, Packlist, Warehouse Transfer, Barcode and New Format — or Box Summary / Out of stock for all units together.";
    return;
    
  }
    $("boxWrap").hidden=sWhT!=="BoxSum";
  if(sWhT==="BoxSum"){
    $("splWrap").hidden=true;
    $("stblWrap").hidden=true;
    $("sstk").hidden=true;
    boxSumRender();
    return;
    
  }
    const isPL=sWhT==="Packlist"||sWhT==="Transfer"||sWhT==="Barcode"||sWhT==="NewFormat"||sWhT==="OtherPL";
  const isBC=sWhT==="Barcode",isNF=sWhT==="NewFormat",isOP=sWhT==="OtherPL";
  $("nfDates").hidden=!isNF;
  $("bcDateL").hidden=!isBC;
  $("nfPrint").hidden=!isNF;
  document.querySelectorAll("#splWrap button[data-u]").forEach(b=>b.textContent="Download "+b.dataset.u+(isBC?" barcode PDF":isNF?" new format":isOP?" other packlist":" CSV"));
  $("splWrap").hidden=!isPL;
  $("stblWrap").hidden=isPL;
  $("sstk").hidden=isPL;
    if(isPL){
    {
      const sel=$("splFc"),bulk=POTYPE==="Bulk";
      sel.hidden=!bulk;
      if(bulk){
        const u0=$("splU").value,cur=sel.value,WN=whMap(u0),fcs=withFc("",()=>fcsOf(u0)).sort((a,b)=>(WN[a]||999)-(WN[b]||999)),inf=fcsOf.info;
           sel.innerHTML=`<option value="">All Amazon warehouses (${fcs.length}) — separate files</option><option value="*"${cur==="*"?" selected":""}>All Amazon warehouses (${fcs.length}) — one combined file</option>`+fcs.map(k=>`<option value="${esc(k)}"${k===cur?" selected":""}>WH ${pad2(WN[k]||0)} — ${esc(inf.get(k).name)} (${inf.get(k).n})</option>`).join("");
        if(cur&&cur!=="*"&&!fcs.includes(cur))sel.value="";
        
      }
      else sel.value="";
      
    }
      const M=modeOf(),u=$("splU").value,pr=M.rows(u);
    if(M.name==="New_Format"){
      nfAutoDates(u);
      
    }
    $("scount").textContent=M.name==="New_Format"?(()=>{
      const t=nfTotals(pr);
      return`New Format ${u}: ${t.lines} line items — ${t.units} units — ${t.wh} WH nos — ${t.skus} SKUs`;
      
    }
    )():M.title==="Barcode"?`Barcode ${u}: ${pr.length} labels — ${Math.ceil(pr.length/BC.per)} pages (A4, 3 × 9 per page, Packlist order)`:`${M.title} ${u}: ${pr.length} lines — ${pr.reduce((a,r)=>a+(+r[M.q]||0),0).toLocaleString()} units`;
       $("splh").innerHTML="<tr>"+M.h.map(h=>`<th>${esc(h)}</th>`).join("")+"</tr>";
       $("splb").innerHTML=pr.length?pr.map(r=>`<tr${r.first?' class="whstart"':""}>`+r.map((v,i)=>(M.name==="New_Format"||M.name==="Other_Packlist")&&i===1?`<td>${v?`<img class="thumb" src="${esc(v)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'No image',className:'noimg'}))">`:'<span class="noimg">No image</span>'
  }
  </td>`:`<td${i===M.q?' class="num"':i===M.sku?' class="sku"':""}>${esc(v)}</td>`).join("")+"</tr>").join(""):`<tr><td class="empty" colspan="${M.h.length}">No lines for this unit.</td></tr>`;return;}
 $("stb").innerHTML=rows.length?rows.map(r=>`<tr><td>${
    esc(r[0])
  }
  </td><td>${esc(r[1])}</td><td>${
    esc(r[2])
  }
  </td><td class="sku">${esc(r[3])}</td><td class="sku">${
    r[4]?esc(r[4]):'<span class="miss">Not in mapping</span>'
  }
  </td><td class="num">${esc(r[5])}</td><td class="num">${
    esc(r[6])
  }
  </td><td>${esc(r[7])}</td><td class="sku" title="${esc(r.tip||"")}">${
    esc(r[8])
  }
  ${
    String(r[4]).includes("+")?' <span class="combo">Main</span>':""
  }
  </td>${[9,10,11].map(i=>`<td class="num${r[i]!==""&&+r[i]<=0?" zero":""}">${esc(r[i])}</td>`).join("")}<td>${r[4]?`<select class="whsel wh-${String(r[12]).replace(/\s+/g,"").toLowerCase()}${r.manual?" manual":""}" data-k="${esc(r.key)}" title="${r.manual?"Changed manually — auto was "+esc(r.auto):"Auto selected"}"><option value="">Auto (${esc(!r.manual&&r[12]&&r[12]!==r.auto?r[12]:r.auto)})</option>${[...PLU,"No stock"].map(o=>`<option${r.manual&&r[12]===o?" selected":""}>${o}</option>`).join("")}</select>`:""}</td><td class="num">${esc(r.sales)}</td><td class="num${r.mos!==""&&r.mos!=="∞"&&+r.mos<MOSC.months?" low":""}">${esc(r.mos)}</td><td class="num sendq${r.cut?" cut":""}" title="${r.cut?"Cut from "+esc(r[5]):""}">${r[4]?`<input type="number" class="sqin${r.qman?" man":""}" data-k="${esc(r.key)}" min="0" max="${+r[5]||0}" value="${r.send}" aria-label="Send Qty">`:""}</td></tr>`).join(""):'<tr><td class="empty" colspan="16">No lines match these filters.</td></tr>';
  
};
 {
  const _sr=window.srender;
  window.srender=function(){
    try{
      ensureMerge()
    }
    catch(e){
      
    }
    BSALL=UNIT==="BoxSum";
    sWhT=UNIT==="BoxSum"?"BoxSum":UNIT==="NoStock"?"No stock":(sView==="Lines"?UNIT:sView);
    if(PLU.includes(UNIT)||MERGES[UNIT])$("splU").value=UNIT;
    document.querySelectorAll("#splWrap button[data-u]").forEach(b=>b.hidden=b.dataset.u!==UNIT);
    fcRender();
    _sr();
    if(H.length)render();
    
  };
  
}
 $("sq").addEventListener("input",()=>window.srender());
 $("lsOn").checked=LOWSTK.on;
$("lsMin").value=LOWSTK.min;
const saveLs=()=>{
  try{
    localStorage.setItem("vd-lowstk",JSON.stringify(LOWSTK))
  }
  catch(e){
    
  }
  
};
$("lsOn").addEventListener("change",()=>{
  LOWSTK.on=$("lsOn").checked;
  saveLs();
  window.srender();
  
}
);
$("lsMin").addEventListener("input",()=>{
  const v=parseInt($("lsMin").value,10);
  if(!(v>=1))return;
  LOWSTK.min=v;
  saveLs();
  window.srender();
  
}
);
 $("mosOn").checked=MOSC.on;
$("mosM").value=MOSC.months;
 $("mosOn").addEventListener("change",()=>{
  MOSC.on=$("mosOn").checked;
  saveMos();
  window.srender();
  
}
);
 $("mosM").addEventListener("input",()=>{
  const v=parseFloat($("mosM").value);
  if(!(v>=0))return;
  MOSC.months=v;
  saveMos();
  window.srender();
  
}
);
 $("splU").addEventListener("input",()=>window.srender());
$("splFc").addEventListener("input",()=>window.srender());
 document.querySelector("#splWrap .filters").addEventListener("click",async e=>{
  const b=e.target.closest("button[data-u]");
  if(!b)return;
  const M=modeOf(),u=b.dataset.u;
    if(!window._dls){
    $("splmsg").textContent="Download is not available here";
    return;
    
  }
    const uTag=u.replace(/\s+/g,""),stamp=M.name==="Barcode"?bcDateStr().replace(/\./g,"-"):new Date().toISOString().slice(0,10);
      const build=fc=>{
    const tag=MARKET+"_"+POTYPE+"_"+uTag+(fc?"_WH"+pad2(whMap(u)[fc]||0)+"_"+fc:"")+"_"+stamp;
       if(M.name==="Other_Packlist")return{
      file:"Other_Packlist_"+tag+".html",data:new Blob([opHtml(u)],{
        type:"text/html"
      }
      )
    };
       if(M.name==="New_Format")return{
      file:"New_Format_"+tag+".html",data:new Blob([nfHtml(u)],{
        type:"text/html"
      }
      )
    };
       if(M.name==="Barcode")return{
      file:"Barcode_"+tag+".pdf",data:bcPdf(u)
    };
       return{
      file:M.name+"_"+tag+".csv",data:new Blob([Papa.unparse([M.h].concat(M.rows(u)))],{
        type:"text/csv"
      }
      )
    };
    
  };
    const split=POTYPE==="Bulk"&&!$("splFc").value;
    try{
       if(split){
      const fcs=withFc("",()=>fcsOf(u));
      if(!fcs.length){
        $("splmsg").textContent="No lines for "+u;
        return;
        
      }
          $("splmsg").textContent=`Building ${fcs.length} files…`;
      const zip=new JSZip();
          fcs.forEach(fc=>withFc(fc,()=>{
        const f=build(fc);
        zip.file(f.file,f.data);
        
      }
      ));
          const file=M.name+"_"+MARKET+"_"+POTYPE+"_"+uTag+"_"+fcs.length+"FCs_"+stamp+".zip";
          await window._dls.save({
        filename:file,data:await zip.generateAsync({
          type:"blob"
        }
        )
      }
      );
      $("splmsg").textContent=`Saved ${file} — ${fcs.length} separate files, one per Amazon warehouse`;
      return;
      
    }
       const fc=POTYPE==="Bulk"&&$("splFc").value!=="*"?$("splFc").value:"";
    if(!M.rows(u).length){
      $("splmsg").textContent="No lines for "+u;
      return;
      
    }
       $("splmsg").textContent="Building…";
    const f=build(fc);
    await window._dls.save({
      filename:f.file,data:f.data
    }
    );
       $("splmsg").textContent="Saved "+f.file+((M.name==="New_Format"||M.name==="Other_Packlist")?" — open it in your browser and print (Ctrl+P) to PDF":"");
    
  }
    catch(err){
    $("splmsg").textContent=err&&err.code==="declined"?"":"Download failed ("+(err&&(err.code||err.message)||"error")+")";
    
  }
  
}
);
 $("nfPrint").addEventListener("click",()=>{
  const u=$("splU").value,html=nfHtml(u);
  let w=null;
  try{
    w=window.open("","_blank");
    
  }
  catch(e){
    
  }
    if(w&&w.document){
    w.document.open();
    w.document.write(html.replace("</body>",'<script>window.addEventListener("load",()=>setTimeout(()=>window.print(),300));<\/script></body>'));
    w.document.close();
    $("splmsg").textContent="Print window opened — choose Save as PDF";
    return;
    
  }
    if(window._dls){
    const file="New_Format_"+MARKET+"_"+POTYPE+"_"+u.replace(/\s+/g,"")+"_"+new Date().toISOString().slice(0,10)+".html";
    window._dls.save({
      filename:file,data:new Blob([html],{
        type:"text/html"
      }
      )
    }
    ).then(()=>{
      $("splmsg").textContent="Saved "+file+" — open it and press Ctrl+P → Save as PDF";
      
    }
    ).catch(()=>{
      
    }
    );
    
  }
  
}
);
 $("allZip").addEventListener("click",async()=>{
  const u=$("splU").value,uTag=u.replace(/\s+/g,""),day=new Date().toISOString().slice(0,10);
    if(!window._dls){
    $("splmsg").textContent="Download is not available here";
    return;
    
  }
    const sel=POTYPE==="Bulk"&&$("splFc").value!=="*"?$("splFc").value:"",fcs=POTYPE==="Bulk"&&$("splFc").value!=="*"?(sel?[sel]:withFc("",()=>fcsOf(u))):[""];
    if(!withFc(sel,()=>plRows(u).length)&&!fcs.filter(Boolean).length){
    $("splmsg").textContent="No lines for "+u;
    return;
    
  }
    try{
    $("splmsg").textContent="Building ZIP…";
    const zip=new JSZip();
       fcs.forEach(fc=>withFc(fc,()=>{
      const wn=fc?"WH"+pad2(whMap(u)[fc]||0)+"_"+fc:"",tag=MARKET+"_"+POTYPE+"_"+uTag+(fc?"_"+wn:"")+"_",dir=fc?zip.folder(wn):zip;
          dir.file("Packlist_"+tag+day+".csv",Papa.unparse([PLH].concat(plRows(u))));
          dir.file("Warehouse_Transfer_"+tag+day+".csv",Papa.unparse([TRH].concat(trRows(u))));
          dir.file("Barcode_"+tag+bcDateStr().replace(/\./g,"-")+".pdf",bcPdf(u));
          dir.file("New_Format_"+tag+day+".html",nfHtml(u));
      
    }
    ));
       const file="All_Files_"+MARKET+"_"+POTYPE+"_"+uTag+(sel?"_"+sel:"")+"_"+day+".zip";
       await window._dls.save({
      filename:file,data:await zip.generateAsync({
        type:"blob"
      }
      )
    }
    );
    $("splmsg").textContent=`Saved ${file}`+(fcs.length>1?` — ${fcs.length} warehouse folders × 4 files`:" — 4 files");
    
  }
    catch(err){
    $("splmsg").textContent=err&&err.code==="declined"?"":"ZIP failed ("+(err&&(err.code||err.message)||"error")+")";
    
  }
  
}
);
 $("stb").addEventListener("change",e=>{
  const qi=e.target.closest(".sqin");
  if(qi){
    const k=qi.dataset.k,mx=+qi.max||0;
    let v=parseInt(qi.value,10);
    if(isNaN(v)||v<0)v=0;
    if(v>mx)v=mx;
    if(v===mx)delete QOVR[k];
    else QOVR[k]=v;
    saveQ();
    window.srender();
    return;
    
  }
  const s=e.target.closest(".whsel");
  if(!s)return;
  const k=s.dataset.k;
  if(s.value)OVR[k]=s.value;
  else delete OVR[k];
  saveOvr();
  window.srender();
  
}
);
 $("sWh").onclick=e=>{
  const b=e.target.closest("button");
  if(!b)return;
  sView=b.dataset.v;
  $("sWh").querySelectorAll("button").forEach(x=>x.setAttribute("aria-selected",x===b));
  window.srender();
  
};
 $("sUnit").onclick=e=>{
  const b=e.target.closest("button");
  if(!b)return;
  sView="Lines";
  $("sWh").querySelectorAll("button").forEach(x=>x.setAttribute("aria-selected","false"));
  UNIT=b.dataset.u;
  $("sUnit").querySelectorAll("button").forEach(x=>x.setAttribute("aria-selected",x===b));
  window.srender();
  
};
$("sPO").addEventListener("input",()=>window.srender());
$("sFcF").addEventListener("input",()=>window.srender());
 $("sSt").onclick=e=>{
  const b=e.target.closest("button");
  if(!b)return;
  sSt=b.dataset.v;
  $("sSt").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",x===b));
  window.srender();
  
};
 function loadMapForMarket(){
  let saved=null;
  try{
    saved=JSON.parse(localStorage.getItem(mkKey())||"null")
  }
  catch(e){
    
  }
    if(saved&&saved.rows){
    $("mReset").hidden=false;
    mload(saved.name,saved.rows,"saved "+saved.at);
    
  }
  else{
    $("mReset").hidden=true;
    mapDefault();
    
  }
  
}
 loadMapForMarket();
 function setMarket(m){
  MARKET=m;
  mkSwitch();
  try{
    localStorage.setItem("vd-market",m)
  }
  catch(e){
    
  }
  $("mkt").querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.m===m));
  document.title="Amazon Vendor PO Dashboard — "+m+" "+POTYPE+" PO";
  $("mktTag").textContent=m+" · "+POTYPE+" PO";
  $("mapTabBtn").textContent="Whole Mapping ("+m+")";
  $("stockTabBtn").textContent="Stock Check ("+m+")";
  if(typeof bLoadMarket==="function"&&setMarket._m!==m){
    setMarket._m=m;
    bLoadMarket();
    
  }
  
}
 $("mkt").onclick=e=>{
  const b=e.target.closest("button");
  if(!b||b.dataset.m===MARKET)return;
  setMarket(b.dataset.m);
  loadEditForMarket();
  loadMapForMarket();
  window._autoRefresh&&window._autoRefresh();
  
};
 setMarket(MARKET);
 function setPtype(p){
  POTYPE=p;
  try{
    localStorage.setItem("vd-potype",p)
  }
  catch(e){
    
  }
  $("ptype").querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.p===p));
  setMarket(MARKET);
  
}
 $("ptype").onclick=e=>{
  const b=e.target.closest("button");
  if(!b||b.dataset.p===POTYPE)return;
  setPtype(b.dataset.p);
  loadEditForMarket();
  window._autoRefresh&&window._autoRefresh();
  
};
 setPtype(POTYPE);
 (async()=>{
  let mcp=null;
  try{
    mcp=window.claude?.use?await window.claude.use("mcp"):null;
    
  }
  catch(e){
    mcp=null;
    
  }
  if(!mcp){
    REFMSG="Live stock works only on the claude.ai page (this copy shows saved stock).";
    window.srender&&window.srender();
    return;
    
  }
  const btn=$("sRef");
  btn.hidden=false;
    btn.onclick=async()=>{
    const skus=needSkus();
    if(!skus.length)return;
    btn.disabled=true;
    btn.textContent="Refreshing…";
       const sql="select string_agg(upper(p.sku)||':'||coalesce(u5,0)||':'||coalesce(u3,0)||':'||coalesce(u4,0)||':'||coalesce(u18,0),',') as d from (select s.inventory, sum(case when s.warehouse="+MKS[MARKET].wh[0]+" then s.quantity end) u5, sum(case when s.warehouse="+MKS[MARKET].wh[1]+" then s.quantity end) u3, sum(case when s.warehouse="+MKS[MARKET].wh[2]+" then s.quantity end) u4, sum(case when s.warehouse="+MKS[MARKET].wh[3]+" then s.quantity end) u18 from inventory.physical_product_stock s group by 1) t join inventory.products p on p.id=t.inventory where upper(p.sku) in ("+skus.map(x=>"'"+x+"'").join(",")+")";
       try{
      const res=await mcp.callTool("Ledsone MCP","execute_sql_ledsone",{
        sql
      }
      );
      const pl=res.payload||{
        
      };
      const d=(((pl.data||{
        
      }
      ).rows||[])[0]||{
        
      }
      ).d||"";
          const nm={
        
      };
      d.split(",").filter(Boolean).forEach(it=>{
        const[k,...v]=it.split(":");
        nm[k]=v.map(Number);
        
      }
      );
      STK=nm;
      STKLIVE=true;
      REFMSG="";
      btn._retried=0;
      STKAT=new Date().toLocaleString()+" (live)";
          const bases=skus.filter(x=>!/\dPK$/.test(x)||!nm[x]);
          const q1="select string_agg(sku||':'||n,',') d from (select upper(oc.sku) sku, sum(oc.qty) n from order_management.orders o join order_management.order_item_info oi on oi.order_id=o.id join order_management.order_combo oc on oc.order_item_info_id=oi.id join order_management.sub_source ss on ss.id=o.sub_source_id join order_management.source so on so.id=ss.source_id where so.source_name='AMAZON' and o.market_place in ("+MKS[MARKET].mk+") and o.order_date>=now()-interval '30 days' and coalesce(o.status,'') not ilike '%cancel%' and upper(oc.sku) in ("+skus.map(x=>"'"+x+"'").join(",")+") group by 1) t";
          const q2="with mx as (select max(end_date) m from order_management.amazon_vendor_sales where report_period='DAY' and not is_period_total) select to_char((select m-29 from mx),'DD Mon')||'–'||to_char((select m from mx),'DD Mon YYYY') w, string_agg(asin||':'||n,',') d from (select upper(asin) asin, sum(ordered_units) n from order_management.amazon_vendor_sales, mx where report_period='DAY' and not is_period_total and start_date>mx.m-30 and ordered_units>0 group by 1) t";
          const parse=(res,key)=>{
        const r0=(((res.payload||{
          
        }
        ).data||{
          
        }
        ).rows||[])[0]||{
          
        };
        const o={
          
        };
        String(r0[key]||"").split(",").filter(Boolean).forEach(it=>{
          const[k,v]=it.split(":");
          o[k]=+v||0;
          
        }
        );
        return{
          o,r0
        };
        
      };
          const [a,b]=await Promise.all([mcp.callTool("Ledsone MCP","execute_sql_ledsone",{
        sql:q1
      }
      ),mcp.callTool("Ledsone MCP","execute_sql_ledsone",{
        sql:q2
      }
      )]);
          try{
        const q3="select string_agg(sku||'|'||replace(path,'/img/product_images/',''),',') d from (select distinct on (upper(p.sku)) upper(p.sku) sku, pi.image_path path from inventory.products p join inventory.product_images pi on pi.product_id=p.id where upper(p.sku) in ("+skus.map(x=>"'"+x+"'").join(",")+") order by upper(p.sku), pi.image_ordering, pi.id) t";
        const ri=await mcp.callTool("Ledsone MCP","execute_sql_ledsone",{
          sql:q3
        }
        );
        const d3=((((ri.payload||{
          
        }
        ).data||{
          
        }
        ).rows||[])[0]||{
          
        }
        ).d||"";
        d3.split(",").filter(Boolean).forEach(it=>{
          const[k,v]=it.split("|");
          if(k&&v)IMGDB[k]=v.replace(/\.jpg$/i,"");
          
        }
        );
        
      }
      catch(e){
        
      }
          const pa=parse(a,"d"),pb=parse(b,"d");
      SALES=MKS[MARKET].vendor?{
        seller:pa.o,vendor:pb.o,at:"seller UK+DE last 30 days to "+new Date().toLocaleDateString()+", vendor UK "+(pb.r0.w||"")+" (live)"
      }
      :{
        seller:pa.o,vendor:{
          
        }
        ,at:"seller DE last 30 days to "+new Date().toLocaleDateString()+" (live; no DE vendor sales in DB)"
      };
      window.srender();
      
    }
       catch(err){
      const c=err&&err.code;
      if(err&&err.retryable&&!btn._retried){
        btn._retried=1;
        setTimeout(()=>btn.onclick(),Math.min(15000,err.retryAfterMs||3000));
        
      }
      REFMSG=c==="consent_required"?"Live stock not allowed yet — click Refresh stock (live) and choose Allow.":c==="needs_reauth"?"Reconnect Ledsone MCP in claude.ai Settings → Connectors, then refresh again.":c==="server_not_connected"?"Add the Ledsone MCP connector in claude.ai Settings → Connectors to load live stock.":c==="not_in_manifest"||c==="approval_required"?"Live stock needs your approval — click Refresh stock (live) and choose Allow.":"Live stock could not be loaded ("+(err&&err.message||c||"error")+"). Showing the last saved stock.";
      window.srender();
      
    }
       finally{
      btn.disabled=false;
      btn.textContent="Refresh stock (live)";
      
    }
    
  };
    window._autoRefresh=()=>{
    if(!btn.disabled)btn.onclick();
    
  };
  window._autoRefresh();
  
}
)();
 (async()=>{
  let dls=window.claude?.use?await window.claude.use("downloads"):null;
    if(!dls&&!window.claude)dls={
    save:async({
      filename,data
    }
    )=>{
      const b=data instanceof Blob?data:new Blob([data],{
        type:"text/csv"
      }
      );
      const a=document.createElement("a");
      a.href=URL.createObjectURL(b);
      a.download=filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(()=>URL.revokeObjectURL(a.href),2000);
      
    }
    
  };
    if(!dls)return;
  window._dls=dls;
  const box=$("dl");
  box.hidden=false;
    const sbox=document.querySelector(".sdl");
  sbox.hidden=false;
    sbox.onclick=async e=>{
    const b=e.target.closest("button");
    if(!b)return;
    const rows=[SHEAD].concat(sfiltered().map(r=>r.map((v,i)=>(i===5||i===6||(i>=9&&i<=11&&v!==""))?(+v||0):v).concat([r.sales,r.mos,r[4]?r.send:""])));
    const base="Stock_Check_"+MARKET+"_"+POTYPE+"_"+new Date().toISOString().slice(0,10);
    let file,data;
       if(b.dataset.f==="csv"){
      file=base+".csv";
      data="\ufeff"+Papa.unparse(rows);
      
    }
    else{
      const ws=XLSX.utils.aoa_to_sheet(rows);
      ws["!cols"]=[{
        wch:12
      }
      ,{
        wch:13
      }
      ,{
        wch:16
      }
      ,{
        wch:34
      }
      ,{
        wch:34
      }
      ,{
        wch:10
      }
      ,{
        wch:10
      }
      ,{
        wch:9
      }
      ,{
        wch:18
      }
      ,{
        wch:8
      }
      ,{
        wch:8
      }
      ,{
        wch:8
      }
      ,{
        wch:16
      }
      ];
      const wb=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb,ws,"Stock Check");
      file=base+".xlsx";
      data=new Blob([XLSX.write(wb,{
        bookType:"xlsx",type:"array"
      }
      )]);
      
    }
       try{
      await dls.save({
        filename:file,data
      }
      );
      
    }
    catch(err){
      
    }
    
  };
    const mbox=document.querySelector(".mdl");
  mbox.hidden=false;
    mbox.onclick=async e=>{
    const b=e.target.closest("button");
    if(!b)return;
    const cix=MH.indexOf("Correct SKU"),BMd=mBoxMaps(),ins=(arr,v)=>cix<0?arr.concat([v]):arr.slice(0,cix+1).concat([v],arr.slice(cix+1));
    const rows=[ins(MH,"Box Size")].concat(mfiltered().map(r=>ins(r,mBox(r,BMd))));
    const base="Whole_Mapping_"+MARKET+"_"+POTYPE+"_"+new Date().toISOString().slice(0,10);
    let file,data;
       if(b.dataset.f==="csv"){
      file=base+".csv";
      data="\ufeff"+Papa.unparse(rows);
      
    }
    else{
      const ws=XLSX.utils.aoa_to_sheet(rows);
      const wb=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb,ws,"Mapping");
      file=base+".xlsx";
      data=new Blob([XLSX.write(wb,{
        bookType:"xlsx",type:"array"
      }
      )]);
      
    }
       try{
      await dls.save({
        filename:file,data
      }
      );
      
    }
    catch(err){
      
    }
    
  };
    box.onclick=async e=>{
    const b=e.target.closest("button");
    if(!b)return;
       const vis=H.map((h,i)=>i).filter(i=>!hidden.has(i));
    const rows=[vis.map(i=>H[i])].concat(filtered().map(r=>vis.map(i=>NUM.has(H[i])?(+r[i]):r[i])));
       const base="Edit_Line_Sheet_"+MARKET+"_"+POTYPE+"_"+new Date().toISOString().slice(0,10);
    let file,data;
       if(b.dataset.f==="csv"){
      file=base+".csv";
      data="\ufeff"+Papa.unparse(rows);
      
    }
       else{
      const ws=XLSX.utils.aoa_to_sheet(rows);
      ws["!cols"]=vis.map(i=>({
        wch:H[i]==="Title"?60:Math.max(10,H[i].length+2)
      }
      ));
      const wb=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb,ws,"PO Lines");
      file=base+".xlsx";
      data=new Blob([XLSX.write(wb,{
        bookType:"xlsx",type:"array"
      }
      )]);
      
    }
       try{
      await dls.save({
        filename:file,data
      }
      );
      $("dlmsg").textContent="Saved "+file;
      
    }
       catch(err){
      $("dlmsg").textContent=err.code==="declined"?"":"Download unavailable here ("+(err.code||"error")+")";
      
    }
      
  };
  
}
)();
 