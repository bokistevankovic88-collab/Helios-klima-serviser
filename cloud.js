(()=>{"use strict";

const CFG_KEY="helios_cloud_config_v1";
const AUTH_KEY="helios_cloud_auth_v1";
const ROLE_KEY="helios_cloud_role_v1";
const VAPID_PUBLIC_KEY="BNjCO1NyXbOQ1sk6u1SyuK_-Sv-tk7Ic-If1KoHQmuSDfZySMp5RwpqFND3_v0O8_Cyg_UAyobfKifI_CkCLm1g";
let pollTimer=null;
let refreshPromise=null;

const state={
  config:null,
  auth:null,
  role:localStorage.getItem(ROLE_KEY)||"bobi",
  jobs:[],
  deletedJobIds:new Set(),
  offlineQueue:[],
  offlineSyncing:false,
  finances:[],
  operatingExpenses:[],
  jobPayments:[],
  financeJobId:null,
  calendarOffset:0,
  recoveryToken:null
};

const BRANDS=["Ariston","Aux","Beko","Bosch","Carrier","Clivet","Cooper&Hunter","Daikin","Daitsu","Electrolux","Ferroli","Fox","Fujitsu","Fujitsu General","Galanz","Gorenje","Gree","Haier","Hisense","Hitachi","Hyundai","Kaisai","LG","Midea","Mitsubishi Electric","Mitsubishi Heavy","Olimpia Splendid","Panasonic","Samsung","Sharp","Sinclair","TCL","Tesla","Toshiba","Toshiba Carrier","VIVAX","VOX","York","Maxa","Orion","Tristar","Housel","Bergen","Vending","Favorit","Crown","Daewoo","Chigo","MDV","Whirlpool","Tadiran","Polar","Korel","Maxon","Hokkaido","Frozini","Eskimo"];

function cfg(){
  try{return JSON.parse(localStorage.getItem(CFG_KEY)||"null")}
  catch{return null}
}

function auth(){
  try{return JSON.parse(localStorage.getItem(AUTH_KEY)||"null")}
  catch{return null}
}

function saveAuth(a){
  state.auth=a;
  localStorage.setItem(AUTH_KEY,JSON.stringify(a));
}

function clearAuth(){
  state.auth=null;
  localStorage.removeItem(AUTH_KEY);
}

function esc(x){
  return String(x??"").replace(/[&<>"']/g,m=>({
    "&":"&amp;",
    "<":"&lt;",
    ">":"&gt;",
    '"':"&quot;",
    "'":"&#39;"
  }[m]));
}

function toast(x){
  alert(String(x??""));
}

function configured(){
  state.config=cfg();
  state.auth=auth();
  return !!(state.config?.url&&state.config?.anonKey);
}

/* API SA AUTOMATSKIM OBNAVLJANJEM TOKENA */

async function api(path,opts={},retried=false){

  if(!state.config)state.config=cfg();

  if(!state.config?.url||!state.config?.anonKey)
    throw Error("Cloud nije podešen");

  const h={
    apikey:state.config.anonKey,
    "Content-Type":"application/json",
    ...(opts.headers||{})
  };

  if(state.auth?.access_token){
    h.Authorization="Bearer "+state.auth.access_token;
  }

  const r=await fetch(
    state.config.url.replace(/\/$/,"")+path,
    {...opts,headers:h}
  );

  const txt=await r.text();
  let data;

  try{
    data=txt?JSON.parse(txt):null;
  }catch{
    data=txt;
  }

  if(!r.ok&&r.status===401&&!retried){
    const renewed=await refresh();

    if(renewed){
      return api(path,opts,true);
    }
  }

  if(!r.ok){
    throw Error(
      data?.msg||
      data?.message||
      data?.error_description||
      data?.error||
      txt||
      ("HTTP "+r.status)
    );
  }

  return data;
}

/* PRIJAVA */

async function login(email,password,team){

  const data=await api(
    "/auth/v1/token?grant_type=password",
    {
      method:"POST",
      body:JSON.stringify({email,password})
    }
  );

  saveAuth({
    ...data,
    team_code:team||data.user?.user_metadata?.team_code||""
  });

  return data;
}

/* REGISTRACIJA */

async function signup(email,password,team){

  const data=await api(
    "/auth/v1/signup",
    {
      method:"POST",
      body:JSON.stringify({
        email,
        password,
        data:{team_code:team}
      })
    }
  );

  if(data.access_token){
    saveAuth({...data,team_code:team});
  }

  return data;
}

/* AUTOMATSKO OSVEŽAVANJE SUPABASE TOKENA */

async function refresh(){

  if(refreshPromise)return refreshPromise;

  const oldAuth=state.auth||auth();

  if(!oldAuth?.refresh_token)return false;

  if(!state.config)state.config=cfg();

  if(!state.config?.url||!state.config?.anonKey)
    return false;

  refreshPromise=(async()=>{

    try{

      const r=await fetch(
        state.config.url.replace(/\/$/,"")+
        "/auth/v1/token?grant_type=refresh_token",
        {
          method:"POST",
          headers:{
            apikey:state.config.anonKey,
            "Content-Type":"application/json"
          },
          body:JSON.stringify({
            refresh_token:oldAuth.refresh_token
          })
        }
      );

      const txt=await r.text();
      let data;

      try{
        data=txt?JSON.parse(txt):null;
      }catch{
        data=txt;
      }

      if(!r.ok){
        console.error("Supabase refresh:",data);
        return false;
      }

      saveAuth({
        ...data,
        team_code:
          oldAuth.team_code||
          data.user?.user_metadata?.team_code||
          ""
      });

      return true;

    }catch(e){

      console.error("Refresh error:",e);
      return false;

    }finally{

      refreshPromise=null;

    }

  })();

  return refreshPromise;
}

function team(){
  // Supabase text filteri su osetljivi na velika/mala slova.
  // Ana i Bobi imaju isti tim upisan različitim formatom; koristimo
  // jedinstveni kanonski oblik za sve cloud upite i nove upise.
  return String(
    state.auth?.team_code||
    state.auth?.user?.user_metadata?.team_code||
    ""
  ).trim().toLowerCase();
}

/* OFFLINE PRO — lokalni keš naloga i trajni red izmena */
function offlineKey(kind){return "helios_offline_"+kind+"_"+(team()||"unconfigured");}
function readOfflineQueue(){try{return JSON.parse(localStorage.getItem(offlineKey("queue"))||"[]")}catch{return []}}
function writeOfflineQueue(q){state.offlineQueue=q;localStorage.setItem(offlineKey("queue"),JSON.stringify(q));}
function cacheJobs(rows){try{localStorage.setItem(offlineKey("jobs"),JSON.stringify(rows||[]))}catch(e){console.warn("HELIOS offline cache full",e)}}
function readCachedJobs(){try{return JSON.parse(localStorage.getItem(offlineKey("jobs"))||"[]")}catch{return []}}
function mergeQueuedJobs(rows){let out=[...(rows||[])];for(const op of readOfflineQueue()){if(op.kind==="create"){out=out.filter(x=>x.id!==op.job.id);out.unshift(op.job)}else if(op.kind==="update"){out=out.map(x=>String(x.id)===String(op.id)?{...x,...op.patch,_pendingSync:true}:x)}else if(op.kind==="delete"){out=out.filter(x=>String(x.id)!==String(op.id))}}return out;}
function queueOffline(op){
  const q=readOfflineQueue();
  // Izmene nad lokalno kreiranim nalogom spajaju se u sam create zapis.
  const pendingCreate=q.find(x=>x.kind==="create"&&String(x.job?.id)===String(op.id));
  if(pendingCreate&&op.kind==="update"){pendingCreate.job={...pendingCreate.job,...op.patch};writeOfflineQueue(q);}
  else if(pendingCreate&&op.kind==="delete"){writeOfflineQueue(q.filter(x=>x!==pendingCreate));state.jobs=(state.jobs||[]).filter(x=>String(x.id)!==String(op.id));drawJobs();return;}
  else {q.push({...op,queued_at:new Date().toISOString()});writeOfflineQueue(q);}
  state.jobs=mergeQueuedJobs(state.jobs);drawJobs();
}
async function syncOfflineQueue(){
  if(state.offlineSyncing||!navigator.onLine||!state.auth||!team())return;
  const q=readOfflineQueue();if(!q.length)return;
  state.offlineSyncing=true;const remain=[];const idMap={};
  try{
    for(const op of q){
      try{
        if(op.kind==="create"){
          const payload={...op.job};delete payload.id;delete payload._pendingSync;delete payload._localOnly;
          const result=await createJob(payload),created=Array.isArray(result)?result[0]:result;
          if(!created?.id)throw Error("Server nije vratio ID novog naloga");idMap[op.job.id]=created.id;
          // Push tek nakon potvrđenog upisa u Supabase.
          try{await fetch(state.config.url.replace(/\/$/,"")+"/functions/v1/send-push",{method:"POST",headers:{apikey:state.config.anonKey,Authorization:"Bearer "+state.auth.access_token,"Content-Type":"application/json"},body:JSON.stringify({job_id:created.id})})}catch(pushErr){console.warn("HELIOS offline push:",pushErr)}
        }else if(op.kind==="update"){
          const real=idMap[op.id]||op.id;await updateJob(real,op.patch);
        }else if(op.kind==="delete"){
          const real=idMap[op.id]||op.id;
          await api(`/rest/v1/service_jobs?id=eq.${encodeURIComponent(real)}`,{method:"DELETE",headers:{Prefer:"return=minimal"}});
        }
      }catch(err){remain.push(op);console.warn("HELIOS queued change retained:",err.message)}
    }
    writeOfflineQueue(remain);
    if(!remain.length){await loadJobs();toast("Offline izmene su sinhronizovane.")}
    else {state.jobs=mergeQueuedJobs(readCachedJobs());drawJobs()}
  }finally{state.offlineSyncing=false}
}
window.addEventListener("online",()=>{syncOfflineQueue().catch(e=>console.warn("HELIOS offline sync",e))});
window.addEventListener("offline",()=>{if(typeof toast==="function")toast("Nema interneta — izmene će biti sačuvane na ovom uređaju.")});


/* OFFLINE PRO — poseban pregled reda za sinhronizaciju */
function cloudOfflineOpen(){
  const queue=readOfflineQueue();
  const cached=readCachedJobs();
  const labels={create:"Novi servisni nalog",update:"Izmena servisnog naloga",delete:"Brisanje servisnog naloga"};
  const rows=queue.map((op,i)=>{
    const title=op.kind==="create"?(op.job?.name||"Novi nalog"):(op.kind==="delete"?"Servis "+String(op.id||"").slice(0,8):"Servis "+String(op.id||"").slice(0,8));
    return `<div class="listItem"><div class="main"><b>${esc(labels[op.kind]||"Izmena")}</b><small>${esc(title)} · ${esc(op.queued_at?new Date(op.queued_at).toLocaleString("sr-RS"):"vreme nije zabeleženo")}</small></div><span class="tag warn">ČEKA</span></div>`;
  }).join("");
  document.getElementById("title").textContent="Helios — Offline PRO";
  document.getElementById("screen").innerHTML=`<div class="section">
    <div class="row"><button class="btn" onclick="window.cloudDashboard()">← Nazad</button><button class="btn" onclick="cloudOfflineOpen()">↻ Osveži</button></div>
    <div class="card offline-status-card"><div class="split"><h2>📡 Status veze</h2><span class="tag ${navigator.onLine?"ok":"warn"}">${navigator.onLine?"ONLINE":"OFFLINE"}</span></div>
      <div class="stat"><span>Internet veza</span><b>${navigator.onLine?"Dostupna":"Nije dostupna"}</b></div>
      <div class="stat"><span>Sačuvani lokalni servisni nalozi</span><b>${cached.length}</b></div>
      <div class="stat"><span>Izmene na čekanju</span><b>${queue.length}</b></div>
      <div class="stat"><span>Sinhronizacija</span><b>${state.offlineSyncing?"U TOKU":queue.length?"ČEKA":"AŽURNO"}</b></div>
      <p class="hint">Novi servisni nalozi, promene statusa i brisanja mogu da sačekaju internet. Izmene se čuvaju na ovom uređaju i šalju u zajedničku bazu kada se veza vrati. Drugi uređaj ih vidi tek nakon uspešne sinhronizacije.</p>
      <button class="btn primary" ${!navigator.onLine||!queue.length||state.offlineSyncing?"disabled":""} onclick="cloudOfflineSyncNow()">☁️ Sinhronizuj sada</button>
    </div>
    <div class="card"><h2>Red za sinhronizaciju</h2>${rows||'<div class="empty">Nema izmena na čekanju. Sve je sinhronizovano.</div>'}</div>
    <div class="card"><h3>Važno</h3><p class="hint">Offline red je vezan za ovaj uređaj i prijavljeni tim. Nemoj brisati podatke sajta ili memoriju pregledača dok postoje izmene na čekanju. Zapisnici, fotografije i unos finansija zahtevaju internet.</p></div>
  </div>`;
}
async function cloudOfflineSyncNow(){
  if(!navigator.onLine)return toast("Nema internet veze.");
  if(!state.auth?.access_token)return toast("Prijavi se u Helios da bi sinhronizovao izmene.");
  try{await syncOfflineQueue();cloudOfflineOpen();}catch(e){toast("Sinhronizacija nije uspela: "+e.message);cloudOfflineOpen();}
}

/* KARTONI KLIJENATA — SINHRONIZACIJA IZMEĐU UREĐAJA */
async function syncCustomerRecords(localRows=[]){
  if(!configured()||!state.auth?.access_token||!team())throw Error("Prijavi se u HELIOS cloud da bi sinhronizovao kartone.");
  const t=team();
  const query=`/rest/v1/helios_customers?team_code=eq.${encodeURIComponent(t)}&select=customer_id,customer_data,updated_at&limit=2000`;
  let remote=await api(query);
  const remoteById=new Map((remote||[]).map(x=>[String(x.customer_id),x]));
  const push=[];
  for(const c of (localRows||[])){
    if(!c?.id)continue;
    const old=remoteById.get(String(c.id));
    const localTime=Date.parse(c.updatedAt||0)||0;
    const remoteTime=Date.parse(old?.updated_at||0)||0;
    if(!old||localTime>remoteTime){
      const safe=JSON.parse(JSON.stringify(c));
      // Fotografije ostaju bezbedno na uređaju; tekstualna istorija i podaci o klimi se sinhronizuju.
      safe.photos=[];
      safe.repairs=(safe.repairs||[]).map(r=>({...r,photo:null}));
      push.push({team_code:t,customer_id:String(c.id),customer_data:safe,updated_at:c.updatedAt||new Date().toISOString(),updated_by:state.auth?.user?.id||null});
    }
  }
  if(push.length){
    await api("/rest/v1/helios_customers?on_conflict=team_code,customer_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(push)});
  }
  remote=await api(query);
  return (remote||[]).map(x=>({...x.customer_data,id:String(x.customer_id),updatedAt:x.updated_at||x.customer_data?.updatedAt||new Date().toISOString()}));
}

/* SERVISNI NALOZI */

async function jobs(){

  const t=team();

  if(!t)throw Error("Nedostaje tim kod");

  const rows=await api(
    `/rest/v1/service_jobs?team_code=${encodeURIComponent("eq."+t)}&order=created_at.desc&limit=100`,
    {cache:"no-store"}
  );

  // Sprečava da zastareo ili već započet GET vrati nalog koji je upravo obrisan.
  return (Array.isArray(rows)?rows:[]).filter(
    job=>!state.deletedJobIds.has(String(job.id))
  );
}

async function financeRows(){
  const t=team();
  if(!t)throw Error("Nedostaje tim kod");
  // RLS već ograničava rezultate na korisnikov tim. Ne filtriramo team_code
  // ovde jer stariji finansijski zapisi mogu imati isti kod velikim slovima.
  return api(`/rest/v1/service_finances?select=*&order=work_date.desc,created_at.desc&limit=500`,{cache:"no-store"});
}

async function operatingExpenseRows(){
  const t=team();
  if(!t)throw Error("Nedostaje tim kod");
  return api(`/rest/v1/business_expenses?team_code=${encodeURIComponent("eq."+t)}&order=expense_date.desc,created_at.desc&limit=1000`);
}

async function jobPaymentRows(jobId){
  const t=team();
  if(!t)throw Error("Nedostaje tim kod");
  return api(`/rest/v1/service_payments?job_id=eq.${encodeURIComponent(jobId)}&team_code=eq.${encodeURIComponent(t)}&order=payment_date.desc,created_at.desc&limit=200`);
}

async function createJob(j){

  return api(
    "/rest/v1/service_jobs",
    {
      method:"POST",
      headers:{Prefer:"return=representation"},
      body:JSON.stringify({
        ...j,
        team_code:team(),
        created_by:state.auth?.user?.id||null
      })
    }
  );
}

async function updateJob(id,patch){

  return api(
    `/rest/v1/service_jobs?id=eq.${encodeURIComponent(id)}`,
    {
      method:"PATCH",
      headers:{Prefer:"return=representation"},
      body:JSON.stringify(patch)
    }
  );
}

async function deleteJob(id){

  if(!id){
    toast("Nedostaje ID servisa.");
    return;
  }

  if(!confirm("Da li sigurno želiš da obrišeš ovaj servisni nalog?"))
    return;

  try{

    // PostgREST vraća obrisani ID kada je DELETE uspešan.
    const deleted=await api(
      `/rest/v1/service_jobs?id=eq.${encodeURIComponent(id)}&select=id`,
      {
        method:"DELETE",
        headers:{Prefer:"return=representation"}
      }
    );

    if(!Array.isArray(deleted) ||
       !deleted.some(row=>String(row.id)===String(id))){
      throw Error("Supabase nije potvrdio brisanje ovog servisnog naloga.");
    }

    // Zapamti obrisani ID tokom ove sesije da ga paralelni/stari GET
    // zahtev ili automatsko osvežavanje ne bi vratili u prikaz.
    state.deletedJobIds.add(String(id));
    state.jobs=(state.jobs||[]).filter(
      job=>String(job.id)!==String(id)
    );

    drawJobs();
    toast("Servis je obrisan.");

  }catch(e){
    console.error("HELIOS DELETE ERROR:",e);
    if(!navigator.onLine||/fetch|network|failed to fetch|load failed/i.test(e.message||"")){
      queueOffline({kind:"delete",id});state.deletedJobIds.add(String(id));state.jobs=(state.jobs||[]).filter(x=>String(x.id)!==String(id));drawJobs();toast("Brisanje je zabeleženo offline i čeka potvrdu servera.");
    }else toast("Brisanje nije uspelo: "+e.message);
  }
}

function statusTag(s){

  const map={
    novo:"NOVO",
    preuzeto:"PREUZETO",
    zakazano:"ZAKAZANO",
    teren:"NA TERENU",
    zavrseno:"ZAVRŠENO",
    otkazano:"OTKAZANO"
  };

  return `<span class="cloudStatus s-${esc(s)}">${map[s]||esc(s)}</span>`;
}

/* CLOUD PODEŠAVANJE */

function setup(){

  document.getElementById("title").textContent="Ana ↔ Bobi";

  document.getElementById("screen").innerHTML=`
    <div class="section">
      <div class="card">
        <h2>Cloud podešavanje</h2>
        <p class="muted">Ovo povezuje Anin i Bobijev telefon preko Supabase-a. Lokalni podaci ostaju sačuvani.</p>

        <div class="field">
          <label>Supabase Project URL</label>
          <input id="c_url" placeholder="https://xxxx.supabase.co" value="${esc(state.config?.url||"")}">
        </div>

        <div class="field">
          <label>Supabase anon key</label>
          <textarea id="c_key" rows="3" placeholder="eyJ...">${esc(state.config?.anonKey||"")}</textarea>
        </div>

        <button class="btn primary" onclick="cloudSaveConfig()">Sačuvaj cloud podešavanje</button>

        <p class="hint">Koristi samo javni anon ključ. Nikad ne stavljaj service-role ključ u aplikaciju.</p>
      </div>
    </div>
  `;
}

/* EKRAN ZA PRIJAVU */

function authScreen(){

  stopPoll();

  document.getElementById("title").textContent="Ana ↔ Bobi";

  document.getElementById("screen").innerHTML=`
    <div class="section">

      <div class="card">
        <h2>Helios dispečer</h2>

        <p class="muted">Jedan nalog za Anu, jedan za Bobija. Oboje koristite isti tim kod.</p>

        <div class="field">
          <label>Email</label>
          <input id="cl_email" type="email" autocomplete="username">
        </div>

        <div class="field">
          <label>Lozinka</label>
          <input id="cl_pass" type="password" autocomplete="current-password">
        </div>

        <div class="field">
          <label>Tim kod</label>
          <input id="cl_team" value="HELIOS-BOBI-ANA" autocomplete="off">
        </div>

        <div class="row">
          <button class="btn primary" onclick="cloudLogin()">Prijavi se</button>
          <button class="btn" onclick="cloudSignup()">Napravi nalog</button>
        </div>

        <p class="hint">Ako je uključena potvrda emaila u Supabase-u, prvo potvrdi email.</p>
      </div>

      <div class="card">
        <button class="btn" onclick="cloudSetup()">⚙️ Cloud podešavanje</button>
      </div>

    </div>
  `;
}

/* MARKE KLIMA */

function brandOptions(){

  return `<option value="">Izaberi marku</option>`+
    BRANDS.map(b=>`<option value="${esc(b)}">${esc(b)}</option>`).join("");
}

/* GLAVNI EKRAN */

function dashboard(){

  document.getElementById("title").textContent=
    state.role==="ana"?"Ana — Dispečer":"Bobi — Novi servisi";

  const isAna=state.role==="ana";

  document.getElementById("screen").innerHTML=`
    <div class="section">

      <div class="row">
        <button class="btn" onclick="cloudFinance()">💰 Finansije</button>
        <button class="btn" onclick="guaranteesOpen()">🛡️ Garancije / reklamacije</button>
        <button class="btn ${isAna?"primary":""}" onclick="cloudRole('ana')">Ana</button>
        <button class="btn ${!isAna?"primary":""}" onclick="cloudRole('bobi')">Bobi</button>
        <button class="btn" onclick="cloudRefresh()">↻ Osveži</button>
        <button class="btn" onclick="cloudLogout()">Odjava</button>
      </div>

      <div id="cloudCalendar"></div>

      ${isAna?anaForm():bobiPanel()}

      <div id="cloudJobs"></div>

    </div>
  `;

  drawJobs();
  drawCalendar();
  startPoll();
}

/* ANIN OBRAZAC */

function anaForm(){

  return `
    <div class="card">

      <h2>+ Novi servis</h2>

      <div class="field">
        <label>Ime i prezime</label>
        <input id="j_name">
      </div>

      <div class="two">

        <div class="field">
          <label>Telefon</label>
          <input id="j_phone" inputmode="tel">
        </div>

        <div class="field">
          <label>Datum servisa</label>
          <input id="j_date" type="date">
        </div>

        <div class="field">
          <label>Vreme dolaska</label>
          <input id="j_time" type="time">
        </div>

      </div>

      <div class="field">
        <label>Adresa</label>
        <input id="j_address">
      </div>

      <div class="field">
        <label>Lokacija / Google Maps link</label>
        <input id="j_maps" placeholder="Po želji nalepi link ili adresu">
      </div>

      <div class="two">

        <div class="field">
          <label>Marka</label>
          <select id="j_brand">${brandOptions()}</select>
        </div>

        <div class="field">
          <label>Model</label>
          <input id="j_model" placeholder="Unesi tačan model sa nalepnice">
        </div>

      </div>

      <div class="field">
        <label>Problem</label>
        <textarea id="j_symptom" placeholder="Ne hladi, curi voda, ne pali..."></textarea>
      </div>

      <div class="field">
        <label>Napomena</label>
        <textarea id="j_note"></textarea>
      </div>

      <div class="field">
        <label>Fotografija</label>
        <input id="j_photo" type="file" accept="image/*" capture="environment" onchange="cloudPhoto(this)">
        <div id="j_photo_prev"></div>
      </div>

      <button class="btn primary" onclick="cloudCreateJob()">📤 POŠALJI SERVIS</button>

    </div>
  `;
}

/* BOBIJEV PANEL */

function bobiPanel(){

  return `
    <div class="card">

      <h2>Novi servisi</h2>

      <p class="muted">Kada Ana pošalje nalog, pojaviće se ovde. Status se menja na svim uređajima.</p>

      <div class="row">
        <button class="btn primary" onclick="cloudNotify()">🔔 Dozvoli obaveštenja</button>
      </div>

    </div>
  `;
}


/* DIGITALNI SERVISNI ZAPISNIK */

function reportBlank(job){
  return {
    job_id:job.id,
    work_done:"",
    parts:[],
    photos:[],
    customer_signature:"",
    customer_note:"",
    technician_note:"",
    warranty_months:12
  };
}

async function getReport(jobId){
  const rows=await api(`/rest/v1/service_reports?job_id=eq.${encodeURIComponent(jobId)}&select=*&limit=1`);
  return Array.isArray(rows)&&rows[0]?rows[0]:null;
}

function reportPhotoInput(){
  return `<div class="field"><label>Fotografije rada</label><input id="sr_photos" type="file" accept="image/*" multiple capture="environment" onchange="serviceReportPhotos(this)"><div id="sr_photo_prev" class="thumbs"></div></div>`;
}

function drawReportPhotoPreview(){
  const el=document.getElementById("sr_photo_prev");
  if(!el)return;
  el.innerHTML=(window._heliosReportPhotos||[]).map((p,i)=>`<div class="thumb"><img src="${esc(p)}"><button type="button" onclick="removeServiceReportPhoto(${i})">×</button></div>`).join("");
}

function serviceReportPhotos(input){
  const files=[...(input.files||[])];
  window._heliosReportPhotos=window._heliosReportPhotos||[];
  files.forEach(f=>{const r=new FileReader();r.onload=()=>{window._heliosReportPhotos.push(String(r.result));drawReportPhotoPreview()};r.readAsDataURL(f)});
  input.value="";
}

function removeServiceReportPhoto(i){
  (window._heliosReportPhotos||[]).splice(i,1);drawReportPhotoPreview();
}

function signaturePadHTML(existing=""){
  return `<div class="field"><label>Potpis klijenta</label><div class="signatureWrap"><canvas id="sr_signature" width="1200" height="320" aria-label="Polje za potpis klijenta"></canvas><div class="signatureActions"><button class="btn small" type="button" onclick="clearServiceSignature()">Obriši potpis</button><span class="hint">Potpiši se prstom ili mišem u polju iznad.</span></div></div></div>`;
}

function initSignature(existing=""){
  const c=document.getElementById("sr_signature"); if(!c)return;
  const ctx=c.getContext("2d",{willReadFrequently:true});
  ctx.lineWidth=4;ctx.lineCap="round";ctx.lineJoin="round";ctx.strokeStyle="#071522";
  ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);
  if(existing){
    const img=new Image();
    img.onload=()=>ctx.drawImage(img,0,0,c.width,c.height);
    img.src=existing;
  }
  let drawing=false;
  let last=null;
  const pos=e=>{
    const r=c.getBoundingClientRect();
    return {x:(e.clientX-r.left)*c.width/r.width,y:(e.clientY-r.top)*c.height/r.height};
  };
  c.onpointerdown=e=>{
    e.preventDefault();
    drawing=true;
    last=pos(e);
    try{c.setPointerCapture(e.pointerId)}catch(_){ }
    ctx.beginPath();ctx.moveTo(last.x,last.y);ctx.lineTo(last.x+0.01,last.y+0.01);ctx.stroke();
  };
  c.onpointermove=e=>{
    if(!drawing)return;
    e.preventDefault();
    const p=pos(e);
    ctx.beginPath();ctx.moveTo(last.x,last.y);ctx.lineTo(p.x,p.y);ctx.stroke();
    last=p;
  };
  const end=e=>{drawing=false;last=null;try{if(e?.pointerId!=null)c.releasePointerCapture(e.pointerId)}catch(_){} };
  c.onpointerup=end;c.onpointercancel=end;c.onpointerleave=e=>{if(drawing&&e.buttons===0)end(e)};
}

function clearServiceSignature(){
  const c=document.getElementById("sr_signature");
  if(!c)return;
  const ctx=c.getContext("2d");
  ctx.clearRect(0,0,c.width,c.height);
  ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);
  ctx.strokeStyle="#071522";ctx.lineWidth=4;ctx.lineCap="round";ctx.lineJoin="round";
}

async function serviceReportOpen(jobId){
  const job=(state.jobs||[]).find(j=>j.id===jobId);if(!job)return;
  try{
    const existing=await getReport(jobId);const r=existing?.report_data||reportBlank(job);
    window._heliosReportPhotos=Array.isArray(r.photos)?[...r.photos]:[];
    openModal("Digitalni servisni zapisnik",`<div class="reportHead"><div><h2 style="margin:0">HELIOS — Servisni zapisnik</h2><small>${esc(job.name)} · ${esc(job.phone||"")}</small></div><span class="tag">${esc(job.status||"")}</span></div>
      <div class="two"><div class="field"><label>Datum servisa</label><input id="sr_date" type="date" value="${esc(job.scheduled_date||new Date().toISOString().slice(0,10))}"></div><div class="field"><label>Vreme</label><input id="sr_time" type="time" value="${esc(String(job.scheduled_time||"").slice(0,5))}"></div></div>
      <div class="two"><div class="field"><label>Klijent</label><input id="sr_name" value="${esc(job.name||"")}"></div><div class="field"><label>Telefon</label><input id="sr_phone" value="${esc(job.phone||"")}"></div></div>
      <div class="field"><label>Adresa</label><input id="sr_address" value="${esc(job.address||"")}"></div>
      <div class="two"><div class="field"><label>Marka</label><input id="sr_brand" value="${esc(job.brand||"")}"></div><div class="field"><label>Model</label><input id="sr_model" value="${esc(job.model||"")}"></div></div>
      <div class="field"><label>Kvar / prijava mušterije</label><textarea id="sr_symptom">${esc(job.symptom||"")}</textarea></div>
      <div class="field"><label>Urađeni radovi</label><textarea id="sr_work">${esc(r.work_done||"")}</textarea></div>
      <div class="field"><label>Ugrađeni delovi / materijal</label><textarea id="sr_parts" placeholder="Deo — količina — cena, svaki u novi red">${esc((r.parts||[]).map(x=>`${x.name||""} — ${x.qty||""} — ${x.price||""}`).join("\n"))}</textarea></div>
      <div class="field"><label>Napomena servisera</label><textarea id="sr_tech">${esc(r.technician_note||"")}</textarea></div>
      <div class="field"><label>Garancija (meseci)</label><input id="sr_warranty" type="number" min="0" value="${Number(r.warranty_months??12)}"></div>
      ${reportPhotoInput()}
      ${signaturePadHTML(r.customer_signature||"")}
      <div class="field"><label>Napomena mušterije</label><textarea id="sr_customer_note">${esc(r.customer_note||"")}</textarea></div>
      <div class="row"><button class="btn primary" onclick="serviceReportSave('${jobId}')">💾 Sačuvaj zapisnik</button><button class="btn" onclick="serviceReportPrint('${jobId}')">🖨️ PDF / Štampaj</button></div>
      <p class="hint">Za PDF izaberi „Sačuvaj kao PDF“ u prozoru za štampu.</p>`);
    setTimeout(()=>{drawReportPhotoPreview();initSignature(r.customer_signature||"")},50);
  }catch(e){toast("Zapisnik: "+e.message)}
}

function signatureData(){const c=document.getElementById("sr_signature");return c?c.toDataURL("image/png"):""}

async function serviceReportSave(jobId){
  try{
    const lines=document.getElementById("sr_parts").value.split(/\\n+/).map(x=>x.trim()).filter(Boolean);
    const parts=lines.map(x=>{const a=x.split(/\\s*[—-]\\s*/);return{name:a[0]||x,qty:a[1]||"",price:a[2]||""}});
    const data={job_id:jobId,work_done:document.getElementById("sr_work").value.trim(),parts,photos:window._heliosReportPhotos||[],customer_signature:signatureData(),customer_note:document.getElementById("sr_customer_note").value.trim(),technician_note:document.getElementById("sr_tech").value.trim(),warranty_months:Number(document.getElementById("sr_warranty").value)||0,service_date:document.getElementById("sr_date").value||null,service_time:document.getElementById("sr_time").value||null};
    await api("/rest/v1/service_reports?on_conflict=job_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify({job_id:jobId,team_code:team(),report_data:data,updated_at:new Date().toISOString()})});
    const job=(state.jobs||[]).find(j=>j.id===jobId);
    if(job&&window.heliosNewCustomerFromCloud)await window.heliosNewCustomerFromCloud(job,data);
    await updateJob(jobId,{status:"zavrseno"});
    toast("Zapisnik je sačuvan, klijent je upisana u Korisnike, a nalog završen.");
    await loadJobs();
  }catch(e){toast("Čuvanje zapisnika nije uspelo: "+e.message)}
}

async function serviceReportPrint(jobId){
  try{
    const job=(state.jobs||[]).find(j=>j.id===jobId);const rr=await getReport(jobId);const r=rr?.report_data||reportBlank(job);const parts=(r.parts||[]).map(x=>`<tr><td>${esc(x.name)}</td><td>${esc(x.qty)}</td><td>${esc(x.price)}</td></tr>`).join("");const photos=(r.photos||[]).map(x=>`<img src="${esc(x)}">`).join("");
    const w=window.open("","_blank");if(!w)return toast("Pregledač je blokirao novi prozor");
    w.document.write(`<!doctype html><html lang="sr"><head><meta charset="utf-8"><title>Helios servisni zapisnik</title><style>body{font-family:Arial,sans-serif;padding:30px;color:#111}h1{margin-bottom:4px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:18px 0}.box{border:1px solid #bbb;padding:12px;margin:12px 0;border-radius:8px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #bbb;padding:7px;text-align:left}.photos{display:flex;flex-wrap:wrap;gap:8px}.photos img{width:180px;height:140px;object-fit:cover;border:1px solid #bbb}.sig{max-width:420px;max-height:140px;border:1px solid #bbb}.foot{margin-top:30px;display:flex;justify-content:space-between}.noPrint{margin-bottom:20px}@media print{.noPrint{display:none}}</style></head><body><div class="noPrint"><button onclick="window.print()">Sačuvaj kao PDF / Štampaj</button></div><h1>HELIOS — Servisni zapisnik</h1><div>Klima servis Bobby</div><div class="meta"><div><b>Klijent:</b> ${esc(job?.name||"")}<br><b>Telefon:</b> ${esc(job?.phone||"")}<br><b>Adresa:</b> ${esc(job?.address||"")}</div><div><b>Datum:</b> ${esc(r.service_date||job?.scheduled_date||"")}<br><b>Vreme:</b> ${esc(r.service_time||job?.scheduled_time||"")}<br><b>Klima:</b> ${esc(job?.brand||"")} ${esc(job?.model||"")}</div></div><div class="box"><b>Kvar / prijava</b><p>${esc(job?.symptom||"")}</p></div><div class="box"><b>Urađeni radovi</b><p>${esc(r.work_done||"").replace(/\n/g,"<br>")}</p></div><div class="box"><b>Ugrađeni delovi / materijal</b><table><tr><th>Deo</th><th>Količina</th><th>Cena</th></tr>${parts||"<tr><td colspan=3>Nije navedeno</td></tr>"}</table></div><div class="box"><b>Napomena servisera</b><p>${esc(r.technician_note||"").replace(/\n/g,"<br>")}</p><b>Garancija:</b> ${Number(r.warranty_months||0)} meseci</div>${photos?`<div class="box"><b>Fotografije</b><div class="photos">${photos}</div></div>`:""}${r.customer_note?`<div class="box"><b>Napomena klijenta</b><p>${esc(r.customer_note).replace(/\n/g,"<br>")}</p></div>`:""}<div class="foot"><div><b>Potpis klijenta</b><br>${r.customer_signature?`<img class="sig" src="${esc(r.customer_signature)}">`:"________________________"}</div><div><b>Serviser</b><br><br>________________________</div></div></body></html>`);w.document.close();setTimeout(()=>w.print(),300);
  }catch(e){toast("PDF zapisnika nije moguće otvoriti: "+e.message)}
}

/* PRIKAZ SERVISA */

function drawJobs(){

  const el=document.getElementById("cloudJobs");

  if(!el)return;

  const a=(state.jobs||[]).filter(j=>j.status!=="zavrseno"&&j.status!=="otkazano");

  drawCalendar();

  el.innerHTML=`<div class="card"><div class="split"><b>${navigator.onLine?"🟢 Online":"🟠 Offline — lokalni režim"}</b><span class="tag ${readOfflineQueue().length?"warn":"ok"}">${readOfflineQueue().length?readOfflineQueue().length+" izmena čeka slanje":"Sinhronizovano"}</span></div><p class="hint">Offline se čuvaju novi nalozi, promene statusa i brisanja. Zapisnik, finansije i fotografije zahtevaju internet.</p></div>`+(a.length?`
    <div class="cloudList">

      ${a.map(j=>`

        <div class="card cloudJob">

          <div class="split">

            <div>
              <b>${esc(j.name)}</b>
              <small>${esc(j.phone||"")} · ${esc(j.address||"")}</small>
            ${j.scheduled_date?`<small>📅 Termin: ${esc(j.scheduled_date)}${j.scheduled_time?` · ${esc(String(j.scheduled_time).slice(0,5))}`:""}</small>`:`<small class="muted">Termin nije određen</small>`}
            </div>

            ${j._pendingSync?'<span class="tag warn">ČEKA SINHRONIZACIJU</span>':statusTag(j.status)}

          </div>

          <p><b>${esc(j.brand||"")} ${esc(j.model||"")}</b></p>

          <p>${esc(j.symptom||"")}</p>

          ${j.note?`<p class="muted">${esc(j.note)}</p>`:""}

          ${j.maps_url?`
            <a class="btn small" href="${esc(j.maps_url)}" target="_blank" rel="noopener">🗺️ Mapa</a>
          `:""}

          <div class="row" style="margin-top:10px">

            ${state.role==="bobi"?`

              <button class="btn" onclick="cloudStatus('${j.id}','preuzeto')">Preuzeto</button>

              <button class="btn" onclick="cloudStatus('${j.id}','teren')">Na terenu</button>

              <button class="btn primary" onclick="cloudStatus('${j.id}','zavrseno')">Završeno</button>

              <button class="btn" onclick="cloudImport('${j.id}')">Dodaj u Korisnike</button>

            `:`

              <button class="btn" onclick="cloudStatus('${j.id}','otkazano')">Otkaži</button>

              <button class="btn" onclick="cloudStatus('${j.id}','zakazano')">Zakazano</button>

            `}

            <button class="btn" onclick="cloudFinanceOpen('${j.id}')">💰 Finansije</button>
            <button class="btn" onclick="serviceReportOpen('${j.id}')">📝 Zapisnik</button>
            <button class="btn" onclick="cloudDeleteJob('${j.id}')">🗑 Obriši</button>

          </div>

        </div>

      `).join("")}

    </div>
  `:`
    <div class="empty">Nema aktivnih servisnih naloga. Završeni servisi su prebačeni u Korisnike.</div>
  `);
}


/* ZAJEDNIČKI NEDELJNI KALENDAR */

function calendarDateKey(d){
  const y=d.getFullYear();
  const m=String(d.getMonth()+1).padStart(2,"0");
  const day=String(d.getDate()).padStart(2,"0");
  return `${y}-${m}-${day}`;
}

function calendarMonday(offset=0){
  const d=new Date();
  d.setHours(0,0,0,0);
  const weekday=(d.getDay()+6)%7;
  d.setDate(d.getDate()-weekday+(Number(offset)||0)*7);
  return d;
}

function calendarShift(amount){
  state.calendarOffset=(Number(state.calendarOffset)||0)+amount;
  drawCalendar();
}

function calendarCurrent(){
  state.calendarOffset=0;
  drawCalendar();
}

function calendarStatus(s){
  const labels={novo:"NOVO",preuzeto:"PREUZETO",zakazano:"ZAKAZANO",teren:"NA TERENU",zavrseno:"ZAVRŠENO"};
  return labels[s]||"ZAKAZANO";
}

function drawCalendar(){
  const root=document.getElementById("cloudCalendar");
  if(!root)return;
  const start=calendarMonday(state.calendarOffset||0);
  const end=new Date(start);end.setDate(end.getDate()+6);
  const monthFmt=new Intl.DateTimeFormat("sr-RS",{day:"numeric",month:"long"});
  const range=`${monthFmt.format(start)} – ${monthFmt.format(end)} ${end.getFullYear()}`;
  const days=["Ponedeljak","Utorak","Sreda","Četvrtak","Petak","Subota","Nedelja"];
  const jobs=(state.jobs||[]).filter(j=>j.scheduled_date&&j.status!=="otkazano");
  const today=calendarDateKey(new Date());
  const cells=days.map((label,i)=>{
    const date=new Date(start);date.setDate(start.getDate()+i);
    const key=calendarDateKey(date);
    const items=jobs.filter(j=>j.scheduled_date===key).sort((a,b)=>(a.scheduled_time||"99:99").localeCompare(b.scheduled_time||"99:99")||(a.name||"").localeCompare(b.name||"","sr"));
    return `<div class="card" style="margin:0;min-width:190px;${key===today?"border:2px solid var(--primary,#25865b);":""}">
      <div class="split"><b>${label}</b><span class="tag ${key===today?"ok":""}">${date.getDate()}.${date.getMonth()+1}.</span></div>
      <div class="tag" style="display:inline-block;margin-top:6px">${items.length} ${items.length===1?"posao":"poslova"}</div>
      ${items.length?items.map(j=>`<div class="plannerJob" onclick="serviceReportOpen('${j.id}')" style="border-top:1px solid var(--border,#ddd);padding-top:9px;margin-top:9px;cursor:pointer">
        <b>${j.scheduled_time?`🕒 ${esc(String(j.scheduled_time).slice(0,5))} · `:"🕒 Vreme nije određeno · "}${esc(j.name||"Bez imena")}</b>
        <small style="display:block">${esc(j.brand||"")} ${esc(j.model||"")}</small>
        <small style="display:block">${esc(j.phone||"")}</small>
        ${j.address?`<small style="display:block">📍 ${esc(j.address)}</small>`:""}
        ${j.maps_url?`<small style="display:block"><a href="${esc(j.maps_url)}" target="_blank" rel="noopener">Otvori lokaciju u Maps</a></small>`:""}
        <span class="tag ${j.status==="zavrseno"?"ok":j.status==="zakazano"?"warn":""}">${calendarStatus(j.status)}</span>
      </div>`).join(""):`<p class="muted" style="margin:10px 0 0">Nema termina</p>`}
    </div>`;
  }).join("");
  root.innerHTML=`<div class="card">
    <div class="split" style="gap:8px;flex-wrap:wrap"><div><h2 style="margin:0">📅 Nedeljni kalendar</h2><small class="muted">${range}</small></div>
      <div class="row"><button class="btn small" onclick="calendarShift(-1)">← Prethodna</button><button class="btn small" onclick="calendarCurrent()">Ova nedelja</button><button class="btn small" onclick="calendarShift(1)">Sledeća →</button></div>
    </div>
    <div class="plannerQuick"><button class="btn small primary" onclick="plannerTodayList()">📋 Današnji spisak</button><span class="hint">Klik na servis otvara zapisnik. Termini se automatski povlače iz zajedničkih naloga.</span></div>
    <div style="display:grid;grid-template-columns:repeat(7,minmax(190px,1fr));gap:8px;overflow-x:auto;padding-bottom:6px">${cells}</div>
  </div>`;
}


function plannerTodayList(){
  const today=calendarDateKey(new Date());
  const a=(state.jobs||[]).filter(j=>j.scheduled_date===today&&j.status!=="otkazano").sort((x,y)=>(x.scheduled_time||"99:99").localeCompare(y.scheduled_time||"99:99"));
  openModal("Današnji servisi",a.length?`<div class="cloudList">${a.map((j,i)=>`<div class="card"><div class="split"><b>${i+1}. ${esc(j.scheduled_time?String(j.scheduled_time).slice(0,5):"Bez vremena")} — ${esc(j.name)}</b>${statusTag(j.status)}</div><small>${esc(j.phone||"")} · ${esc(j.address||"")}</small><div class="row" style="margin-top:10px"><button class="btn" onclick="serviceReportOpen('${j.id}')">📝 Zapisnik</button>${j.maps_url?`<a class="btn" href="${esc(j.maps_url)}" target="_blank" rel="noopener">🗺️ Navigacija</a>`:""}</div></div>`).join("")}</div>`:`<div class="empty">Danas nema zakazanih servisa.</div>`);
}


/* GARANCIJE I REKLAMACIJE */


/* DNEVNE RUTE — pregled zakazanih servisa i Google Maps navigacija */
function routeDateToday(){
  const d=new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
const ROUTE_HOME_KEY="helios_route_home_v1";
let heliosRoutePlan=null;
let heliosRouteJobs=[];
const ROUTE_DEMO_KEY="helios_route_demo_v1";
let heliosRouteDemo=false;
function routeDemoSamples(){
  return [
    {id:"demo-client-1",name:"DEMO – Marko Petrović",phone:"0600000001",address:"Knez Mihailova 1, Beograd",brand:"Gree",model:"Lomo",scheduled_time:"09:00",symptom:"Slabo hladi"},
    {id:"demo-client-2",name:"DEMO – Jelena Marković",phone:"0600000002",address:"Bulevar Zorana Đinđića 12, Beograd",brand:"Midea",model:"Mission",scheduled_time:"10:30",symptom:"Potrebno redovno čišćenje"},
    {id:"demo-client-3",name:"DEMO – Nikola Jovanović",phone:"0600000003",address:"Glavna 18, Zemun, Beograd",brand:"Hisense",model:"Energy",scheduled_time:"12:00",symptom:"Ne pokreće se"},
    {id:"demo-client-4",name:"DEMO – Milica Ilić",phone:"0600000004",address:"Surčinska 1, Beograd",brand:"Samsung",model:"WindFree",scheduled_time:"13:30",symptom:"Provera rada"},
    {id:"demo-client-5",name:"DEMO – Stefan Nikolić",phone:"0600000005",address:"Batajnički drum 10, Beograd",brand:"Vivax",model:"R Design",scheduled_time:"15:00",symptom:"Curkanje vode"}
  ];
}
function routeDemoLoad(){try{return JSON.parse(localStorage.getItem(ROUTE_DEMO_KEY)||"null")}catch{return null}}
function routeDemoPersist(){try{localStorage.setItem(ROUTE_DEMO_KEY,JSON.stringify(heliosRoutePlan))}catch(e){toast("Demo ruta nije sačuvana na ovom uređaju.")}}
function routeDemoOpen(){
  heliosRouteDemo=true;heliosRouteJobs=routeDemoSamples();
  const saved=routeDemoLoad();
  heliosRoutePlan=saved||{team_code:"DEMO-LOCAL",route_date:routeDateToday(),start_address:"Trg republike, Beograd",status:"draft",stops:heliosRouteJobs.map(j=>({job_id:j.id,status:"pending",arrived_at:null,started_at:null,finished_at:null,note:""})),start_time:null,end_time:null,start_odometer:"302150",end_odometer:null,updated_at:new Date().toISOString(),demo:true};
  heliosRoutePlan.demo=true;heliosRoutePlan.stops=routeMergeStops(heliosRoutePlan,heliosRouteJobs);routeRender();
}
function routeDemoReset(){
  try{localStorage.removeItem(ROUTE_DEMO_KEY)}catch{}
  heliosRouteDemo=true;heliosRouteJobs=routeDemoSamples();
  heliosRoutePlan={team_code:"DEMO-LOCAL",route_date:routeDateToday(),start_address:"Trg republike, Beograd",status:"draft",stops:heliosRouteJobs.map(j=>({job_id:j.id,status:"pending",arrived_at:null,started_at:null,finished_at:null,note:""})),start_time:null,end_time:null,start_odometer:"302150",end_odometer:null,updated_at:new Date().toISOString(),demo:true};
  routeDemoPersist();routeRender();toast("Demo podaci su vraćeni na početno stanje.");
}
function routeDemoExit(){heliosRouteDemo=false;routesOpen(routeDateToday())}

function routeHome(){try{return localStorage.getItem(ROUTE_HOME_KEY)||""}catch{return ""}}
// Smart Routes: geocode addresses and optimize the remaining stops by real road distance.
async function routeGeocodeAddress(address){
  const q=String(address||"").trim();if(!q)throw Error("Nedostaje adresa.");
  const url="https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=rs&q="+encodeURIComponent(q+( /serbia|srbija/i.test(q)?"":", Srbija"));
  const r=await fetch(url,{headers:{"Accept":"application/json","Accept-Language":"sr"}});
  if(!r.ok)throw Error("Geokodiranje trenutno nije dostupno ("+r.status+").");
  const rows=await r.json();if(!rows?.length)throw Error("Nije pronađena adresa: "+q);
  return [Number(rows[0].lon),Number(rows[0].lat)];
}
async function routeOptimize(){
  if(!heliosRoutePlan||!Array.isArray(heliosRoutePlan.stops))return;
  if(heliosRoutePlan.status!=="draft") {toast("Redosled može da se optimizuje pre početka rute.");return;}
  const home=(document.getElementById("routeHomeAddress")?.value||heliosRoutePlan.start_address||"").trim();
  if(!home){toast("Prvo unesi početnu kućnu adresu.");document.getElementById("routeHomeAddress")?.focus();return;}
  const btn=document.getElementById("routeOptimizeBtn");if(btn){btn.disabled=true;btn.textContent="⏳ Računam najbolju rutu…";}
  try{
    heliosRoutePlan.start_address=home;
    const active=heliosRoutePlan.stops.filter(s=>!['done','no_show','postponed'].includes(s.status));
    const tail=heliosRoutePlan.stops.filter(s=>['no_show','postponed'].includes(s.status));
    const done=heliosRoutePlan.stops.filter(s=>s.status==='done');
    const withAddress=active.map(s=>({stop:s,job:routeStopData(s)})).filter(x=>(x.job.address||'').trim());
    const withoutAddress=active.filter(s=>!(routeStopData(s).address||'').trim());
    if(withAddress.length<2){toast("Potrebne su najmanje dve adrese klijenata za optimizaciju.");return;}
    toast("Pronalazim lokacije klijenata…");
    const coords=[await routeGeocodeAddress(home)];
    for(let i=0;i<withAddress.length;i++){
      if(i>0)await new Promise(resolve=>setTimeout(resolve,1100));
      coords.push(await routeGeocodeAddress(withAddress[i].job.address));
    }
    if(coords.length>50)throw Error("Za jednu optimizaciju podržano je najviše 49 klijenata.");
    const coordText=coords.map(c=>c.join(',')).join(';');
    const matrixUrl='https://router.project-osrm.org/table/v1/driving/'+coordText+'?annotations=distance&sources=all&destinations=all';
    toast("Računam redosled vožnje…");
    const response=await fetch(matrixUrl);if(!response.ok)throw Error("Servis za izračunavanje rute nije dostupan.");
    const matrix=await response.json();if(matrix.code!=='Ok'||!Array.isArray(matrix.distances))throw Error("Nije moguće izračunati putne udaljenosti.");
    const remaining=new Set(withAddress.map((_,i)=>i+1));const ordered=[];let current=0;
    while(remaining.size){let best=null,bestDistance=Infinity;for(const idx of remaining){const d=matrix.distances[current]?.[idx];if(Number.isFinite(d)&&d<bestDistance){bestDistance=d;best=idx;}}
      if(best===null)throw Error("Nije pronađena putna veza do jednog od klijenata.");
      ordered.push(withAddress[best-1].stop);remaining.delete(best);current=best;
    }
    heliosRoutePlan.stops=[...done,...ordered,...withoutAddress,...tail];
    await routeSaveCurrent(false);routeRender();
    toast("Pametna ruta je optimizovana po udaljenosti vožnje od kuće i sačuvana.");
  }catch(e){toast("Optimizacija nije uspela: "+e.message);}
  finally{const b=document.getElementById("routeOptimizeBtn");if(b){b.disabled=false;b.textContent="✨ Optimizuj redosled (najbliži prvi)";}}
}
function routeMapsUrl(items,origin){
  const valid=(items||[]).filter(j=>(j.address||"").trim());
  if(!valid.length)return "";
  const params=new URLSearchParams({api:"1",origin:(origin||"").trim()||"Current+Location",destination:valid[valid.length-1].address.trim(),travelmode:"driving"});
  if(valid.length>1)params.set("waypoints",valid.slice(0,-1).map(j=>j.address.trim()).join("|"));
  return "https://www.google.com/maps/dir/?"+params.toString();
}
function routePlanDefaults(date,jobsList){
  return {team_code:team(),route_date:date,start_address:routeHome(),status:"draft",stops:(jobsList||[]).map(j=>({job_id:j.id,status:"pending",arrived_at:null,started_at:null,finished_at:null,note:""})),start_time:null,end_time:null,start_odometer:null,end_odometer:null,updated_at:new Date().toISOString()};
}
async function routePlanLoad(date){
  const rows=await api(`/rest/v1/helios_route_plans?team_code=eq.${encodeURIComponent(team())}&route_date=eq.${encodeURIComponent(date)}&select=*&limit=1`);
  return rows?.[0]||null;
}
async function routePlanSave(plan){
  plan.team_code=team();plan.updated_at=new Date().toISOString();
  const rows=await api('/rest/v1/helios_route_plans?on_conflict=team_code,route_date',{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify(plan)});
  return rows?.[0]||plan;
}
function routeMergeStops(plan,jobsList){
  const old=Array.isArray(plan?.stops)?plan.stops:[];
  const map=new Map(old.map(s=>[s.job_id,s]));
  const current=new Map((jobsList||[]).map(j=>[j.id,j]));
  const stops=old.filter(s=>current.has(s.job_id));
  for(const j of jobsList||[])if(!map.has(j.id))stops.push({job_id:j.id,status:"pending",arrived_at:null,started_at:null,finished_at:null,note:""});
  return stops;
}
function routeStopData(stop){return heliosRouteJobs.find(j=>j.id===stop.job_id)||{id:stop.job_id,name:"Servis nije pronađen",address:"",phone:""}}
function routeTime(value){return value?new Date(value).toLocaleTimeString("sr-RS",{hour:"2-digit",minute:"2-digit"}):"—"}
function routeStatusLabel(s){return ({pending:"Čeka",arrived:"Stigao",working:"Servis u toku",done:"Završeno",no_show:"Klijent nije tu",postponed:"Odloženo"})[s]||"Čeka"}
function routeStatusClass(s){return s==="done"?"ok":(s==="no_show"||s==="postponed")?"warn":""}
function routeStopUpdate(jobId,patch){
  const s=heliosRoutePlan.stops.find(x=>x.job_id===jobId);if(!s)return;
  Object.assign(s,patch);routeRender();
}
async function routeSaveCurrent(showToast=true){
  try{if(!heliosRoutePlan)return;heliosRoutePlan.start_address=(document.getElementById("routeHomeAddress")?.value||heliosRoutePlan.start_address||"").trim();
    heliosRoutePlan.start_odometer=document.getElementById("routeStartKm")?.value||heliosRoutePlan.start_odometer||null;
    heliosRoutePlan.end_odometer=document.getElementById("routeEndKm")?.value||heliosRoutePlan.end_odometer||null;
    heliosRoutePlan.stops=heliosRoutePlan.stops||[];
    if(heliosRouteDemo){routeDemoPersist();if(heliosRoutePlan.start_address)localStorage.setItem(ROUTE_HOME_KEY,heliosRoutePlan.start_address);if(showToast)toast("Demo ruta je sačuvana samo na ovom uređaju.");return;}
    await routePlanSave(heliosRoutePlan);if(heliosRoutePlan.start_address)localStorage.setItem(ROUTE_HOME_KEY,heliosRoutePlan.start_address);
    if(showToast)toast("Ruta je sačuvana i sinhronizovana sa Anom.");
  }catch(e){toast("Čuvanje rute nije uspelo: "+e.message)}
}
async function routeReorder(jobId,delta){
  const a=heliosRoutePlan.stops,idx=a.findIndex(s=>s.job_id===jobId),to=idx+delta;if(idx<0||to<0||to>=a.length)return;
  [a[idx],a[to]]=[a[to],a[idx]];await routeSaveCurrent(false);routeRender();
}
async function routeSetStopStatus(jobId,status){
  const s=heliosRoutePlan.stops.find(x=>x.job_id===jobId);if(!s)return;
  const now=new Date().toISOString(),patch={status};
  if(status==="arrived")patch.arrived_at=now;
  if(status==="working")patch.started_at=now;
  if(status==="done")patch.finished_at=now;
  Object.assign(s,patch);
  try{
    const j=routeStopData(s);
    if(!heliosRouteDemo){
      if(status==="working"&&j.id)await updateJob(j.id,{status:"teren",updated_at:now});
      if(status==="done"&&j.id)await updateJob(j.id,{status:"zavrseno",updated_at:now});
    }
    await routeSaveCurrent(false);toast("Status posete je sačuvan.");routeRender();
  }catch(e){toast("Status nije sačuvan: "+e.message)}
}
async function routeStart(){
  if(!heliosRoutePlan)return;heliosRoutePlan.status="active";heliosRoutePlan.start_time=new Date().toISOString();
  await routeSaveCurrent(false);toast("Ruta je započeta.");routeRender();
}
async function routeFinish(){
  if(!heliosRoutePlan)return;heliosRoutePlan.status="finished";heliosRoutePlan.end_time=new Date().toISOString();
  await routeSaveCurrent(false);toast("Ruta je završena i arhivirana.");routeRender();
}
async function routeAddScheduled(){
  const date=document.getElementById("routeDate")?.value||routeDateToday();
  const added=heliosRouteJobs.filter(j=>!heliosRoutePlan.stops.some(s=>s.job_id===j.id));
  heliosRoutePlan.stops.push(...added.map(j=>({job_id:j.id,status:"pending",arrived_at:null,started_at:null,finished_at:null,note:""})));
  await routeSaveCurrent(false);routeRender();toast(added.length?`Dodato servisa: ${added.length}`:"Svi zakazani servisi su već u ruti.");
}
function routeRender(){
  const p=heliosRoutePlan;if(!p)return;
  const date=p.route_date||routeDateToday(),stops=p.stops||[],jobsList=stops.map(routeStopData),valid=jobsList.filter(j=>(j.address||"").trim());
  const maps=routeMapsUrl(jobsList,p.start_address),done=stops.filter(s=>s.status==="done").length,remaining=stops.length-done;
  document.getElementById("title").textContent="HELIOS RUTE PRO";
  document.getElementById("screen").innerHTML=`<div class="section">
    <div class="card">
      <div class="split"><div><h2>🗺️ HELIOS RUTE PRO</h2><p class="muted">Ana planira · Bobi izvršava · ručna evidencija poseta</p></div><span class="tag">${heliosRouteDemo?"DEMO · LOKALNO":p.status==="active"?"AKTIVNA":p.status==="finished"?"ZAVRŠENA":"PLANIRANJE"}</span></div>
      ${heliosRouteDemo?`<div class="card" style="background:#fff8df;border:1px solid #e7c66a;margin:10px 0"><b>🧪 DEMO REŽIM – пробни подаци</b><p class="hint">Ови клијенти су измишљени. Промене се чувају само на овом уређају и не мењају стварне налоге, кориснике или финансије.</p><div class="row" style="flex-wrap:wrap"><button class="btn small" onclick="routeDemoReset()">↻ Ресетуј тест</button><button class="btn small" onclick="routeDemoExit()">Излаз из DEMO режима</button></div></div>`:`<div class="row" style="margin:8px 0"><button class="btn small" onclick="routeDemoOpen()">🧪 Отвори DEMO тест са пробним клијентима</button></div>`}
      <div class="grid2"><div class="field"><label>Datum руте</label><input id="routeDate" type="date" value="${esc(date)}" onchange="routesOpen(this.value)"></div><div class="field"><label>Polazna kilometraža (km)</label><input id="routeStartKm" type="number" min="0" step="1" placeholder="npr. 302150" value="${esc(p.start_odometer??"")}"></div></div>
      <div class="field"><label>Početna adresa – kuća</label><input id="routeHomeAddress" value="${esc(p.start_address||"")}" placeholder="Unesi kućnu adresu u aplikaciji"></div>
      <div class="grid2"><div class="stat"><span>Ukupno klijenata</span><b>${stops.length}</b></div><div class="stat"><span>Završeno / preostalo</span><b>${done} / ${remaining}</b></div></div>
      <div class="field"><label>Završna kilometraža (km)</label><input id="routeEndKm" type="number" min="0" step="1" placeholder="Unesi na kraju dana" value="${esc(p.end_odometer??"")}"></div>
      <div class="row" style="flex-wrap:wrap;margin-top:8px"><button class="btn primary" id="routeOptimizeBtn" onclick="routeOptimize()">✨ Optimizuj redosled (najbliži prvi)</button><button class="btn" onclick="routeSaveCurrent()">Sačuvaj plan</button><button class="btn" onclick="routeAddScheduled()">＋ Dodaj nove naloge</button></div>
      <div class="row" style="flex-wrap:wrap;margin-top:8px">${maps?`<a class="btn" style="text-decoration:none" href="${esc(maps)}" target="_blank" rel="noopener">🧭 Otvori celu rutu</a>`:""}${p.status==="draft"?`<button class="btn primary" onclick="routeStart()">▶ Započni rutu</button>`:p.status==="active"?`<button class="btn primary" onclick="routeFinish()">✓ Završi rutu</button>`:""}</div>
      <p class="hint">Kućna adresa se čuva na ovom uređaju i u planu rute. Unesi je prvi put, pa će ostati zapamćena.</p>
    </div>
    ${stops.length?stops.map((s,i)=>{const j=routeStopData(s);const nav=j.address?`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(j.address)}&travelmode=driving`:"";const search=j.address?`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.address)}`:"";return `<div class="card" style="border-left:4px solid ${s.status==="done"?"#27966a":s.status==="no_show"||s.status==="postponed"?"#d49a36":"#2c83b9"}">
      <div class="split"><b>${i+1}. ${esc(j.name||"Bez imena")}</b><span class="tag ${routeStatusClass(s.status)}">${routeStatusLabel(s.status)}</span></div>
      <p style="margin:6px 0">${search?`<a href="${esc(search)}" target="_blank" rel="noopener" style="color:#8dd7ff;text-decoration:underline">📍 ${esc(j.address)} ↗</a>`:esc(j.address||"Adresa nije uneta")}</p><small>${esc(j.phone||"")}${j.scheduled_time?" · Termin "+esc(j.scheduled_time.slice(0,5)):""}${j.brand?" · "+esc(j.brand)+" "+esc(j.model||""):""}</small>
      <p class="hint" style="margin:7px 0">Dolazak: ${routeTime(s.arrived_at)} · Početak: ${routeTime(s.started_at)} · Kraj: ${routeTime(s.finished_at)}</p>
      <div class="row" style="flex-wrap:wrap;margin-top:8px">${search?`<a class="btn small" style="text-decoration:none" href="${esc(search)}" target="_blank" rel="noopener">🔎 Pronađi u Google Maps</a>`:""}${nav?`<a class="btn small primary" style="text-decoration:none" href="${esc(nav)}" target="_blank" rel="noopener">🧭 Vodi me do adrese</a>`:""}<button class="btn small" onclick="routeReorder('${esc(j.id)}',-1)" ${i===0?"disabled":""}>↑</button><button class="btn small" onclick="routeReorder('${esc(j.id)}',1)" ${i===stops.length-1?"disabled":""}>↓</button></div>
      <div class="row" style="flex-wrap:wrap;margin-top:8px"><button class="btn small" onclick="routeSetStopStatus('${esc(j.id)}','arrived')">Stigao</button><button class="btn small" onclick="routeSetStopStatus('${esc(j.id)}','working')">Počeo servis</button><button class="btn small primary" onclick="routeSetStopStatus('${esc(j.id)}','done')">Završen</button></div>
      <div class="row" style="flex-wrap:wrap;margin-top:6px"><button class="btn small" onclick="routeSetStopStatus('${esc(j.id)}','no_show')">Nije zatečen</button><button class="btn small" onclick="routeSetStopStatus('${esc(j.id)}','postponed')">Odložen</button></div>
    </div>`}).join(""):`<div class="empty">Nema servisnih naloga за овај дан. Изабери други датум или додај налоге када их Ана закаже.</div>`}
    <div class="card"><h3>📊 Sažetak rute</h3><div class="stat"><span>Početak</span><b>${routeTime(p.start_time)}</b></div><div class="stat"><span>Završetak</span><b>${routeTime(p.end_time)}</b></div><div class="stat"><span>Pređeno kilometara</span><b>${p.start_odometer!==null&&p.end_odometer!==null&&Number(p.end_odometer)>=Number(p.start_odometer)?Number(p.end_odometer)-Number(p.start_odometer):"Unesi oba stanja"}</b></div></div>
  </div>`;
}
async function routesOpen(date){
  try{
    heliosRouteDemo=false;
    if(!configured())throw Error("Cloud nije podešen");if(!state.auth){authScreen();return;}
    const selected=date||document.getElementById("routeDate")?.value||routeDateToday();
    state.jobs=await jobs();heliosRouteJobs=(state.jobs||[]).filter(j=>j.scheduled_date===selected&&j.status!=="otkazano").sort((a,b)=>(a.scheduled_time||"99:99").localeCompare(b.scheduled_time||"99:99")||(a.name||"").localeCompare(b.name||"","sr"));
    let saved=null;try{saved=await routePlanLoad(selected)}catch(e){if(/helios_route_plans|relation|does not exist|schema cache/i.test(e.message))throw Error("Potrebna je jednokratna SQL nadogradnja HELIOS RUTE PRO. Pokreni SQL fajl iz ZIP paketa u Supabase SQL Editor-u, pa ponovo otvori Rute.");throw e;}
    heliosRoutePlan=saved||routePlanDefaults(selected,heliosRouteJobs);
    heliosRoutePlan.stops=routeMergeStops(heliosRoutePlan,heliosRouteJobs);
    if(!heliosRoutePlan.start_address)heliosRoutePlan.start_address=routeHome();
    routeRender();
  }catch(e){toast("HELIOS RUTE PRO: "+e.message)}
}

function guaranteeStatus(expiry){
  if(!expiry)return {text:"Bez roka",cls:""};
  const d=new Date(expiry+"T23:59:59");
  const now=new Date();
  if(d<now)return {text:"Istekla",cls:""};
  const days=Math.ceil((d-now)/86400000);
  if(days<=30)return {text:"Ističe za "+days+" dana",cls:"warn"};
  return {text:"Aktivna",cls:"ok"};
}

function guaranteeExpiry(start,months){
  if(!start||!Number(months))return "";
  const d=new Date(start+"T12:00:00");
  d.setMonth(d.getMonth()+Number(months));
  d.setDate(d.getDate()-1);
  return calendarDateKey(d);
}

async function guaranteesLoad(){
  return await api(`/rest/v1/service_guarantees?team_code=eq.${encodeURIComponent(team())}&select=*&order=expiry_date.asc`);
}

async function guaranteesOpen(){
  try{
    // Osvezi servisne naloge direktno iz Supabase-a pre prikaza padajuce liste.
    // Tako lista ne zavisi od toga da li je planer/dashboard prethodno ucitao state.jobs.
    const freshJobs=await jobs();
    state.jobs=Array.isArray(freshJobs)?freshJobs:[];
    const rows=await guaranteesLoad();
    const jobsList=state.jobs;
    openModal("Garancije i reklamacije",`
      <div class="card">
        <h3 style="margin-top:0">➕ Nova garancija</h3>
        <div class="grid2">
          <div class="field"><label>Servis</label><select id="g_job">${jobsList.map(j=>`<option value="${esc(j.id)}">${esc(j.scheduled_date||"")} — ${esc(j.name||"")} — ${esc(j.brand||"")} ${esc(j.model||"")}</option>`).join("")}</select></div>
          <div class="field"><label>Početak garancije</label><input id="g_start" type="date" value="${calendarDateKey(new Date())}"></div>
          <div class="field"><label>Garantni rok (meseci)</label><input id="g_months" type="number" min="0" value="12"></div>
          <div class="field"><label>Status reklamacije</label><select id="g_complaint_status"><option value="nema">Nema reklamacije</option><option value="otvorena">Otvorena</option><option value="u_resavanju">U rešavanju</option><option value="resena">Rešena</option></select></div>
        </div>
        <div class="field"><label>Napomena / reklamacija</label><textarea id="g_note" rows="3" placeholder="Opis reklamacije, dogovor, deo koji je ugrađen..."></textarea></div>
        <button class="btn primary" onclick="guaranteeSave()">💾 Sačuvaj garanciju</button>
      </div>
      <div class="card" style="margin-top:12px">
        <h3 style="margin-top:0">Pregled garancija</h3>
        ${rows.length?`<div class="cloudList">${rows.map(r=>{const j=jobsList.find(x=>x.id===r.job_id)||{};const st=guaranteeStatus(r.expiry_date);return `<div class="card"><div class="split"><b>${esc(j.name||"Nepoznata klijent")}</b><span class="tag ${st.cls}">${st.text}</span></div><small>${esc(j.brand||"")} ${esc(j.model||"")} · ${esc(j.address||"")}</small><div style="margin-top:8px"><b>Garancija:</b> ${esc(r.start_date||"")} → ${esc(r.expiry_date||"")}</div><div><b>Reklamacija:</b> ${esc(r.complaint_status||"nema")}</div>${r.note?`<div class="muted" style="margin-top:6px">${esc(r.note)}</div>`:""}</div>`}).join("")}</div>`:`<div class="empty">Nema evidentiranih garancija.</div>`}
      </div>
    `);
  }catch(e){toast("Garancije nije moguće učitati: "+e.message)}
}

async function guaranteeSave(){
  try{
    const jobId=document.getElementById("g_job")?.value;
    const start=document.getElementById("g_start")?.value;
    const months=Number(document.getElementById("g_months")?.value||0);
    const complaintStatus=document.getElementById("g_complaint_status")?.value||"nema";
    const note=document.getElementById("g_note")?.value.trim()||"";
    if(!jobId)return toast("Izaberi servis");
    const expiry=guaranteeExpiry(start,months);
    await api("/rest/v1/service_guarantees?on_conflict=job_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify({job_id:jobId,team_code:team(),start_date:start||null,warranty_months:months,expiry_date:expiry||null,complaint_status:complaintStatus,note,updated_at:new Date().toISOString()})});
    toast("Garancija je sačuvana");
    guaranteesOpen();
  }catch(e){toast("Čuvanje garancije nije uspelo: "+e.message)}
}

/* FINANSIJE MONTAŽA I SERVISA */

function money(n){
  return (Number(n)||0).toLocaleString("sr-RS",{minimumFractionDigits:2,maximumFractionDigits:2})+" RSD";
}

function financeMaterialTotal(record){
  const r=record||{};
  const fixed=(Number(r.copper_meters)||0)*(Number(r.copper_price)||0)+
    (Number(r.cable_meters)||0)*(Number(r.cable_price)||0)+
    (Number(r.hose_meters)||0)*(Number(r.hose_price)||0);
  const extras=Array.isArray(r.other_items)?r.other_items:[];
  return fixed+extras.reduce((sum,x)=>sum+(Number(x.qty)||0)*(Number(x.price)||0),0);
}

function financeItemsHTML(items){
  const rows=Array.isArray(items)&&items.length?items:[{name:"",qty:"",price:""}];
  return rows.map((x,i)=>`<div class="card" style="padding:10px;margin:8px 0" data-extra-row>
    <div class="field"><label>Opis dodatnog materijala</label><input data-extra-name value="${esc(x.name||"")}" placeholder="Npr. nosači, kanalica, tiplovi..."></div>
    <div class="two"><div class="field"><label>Količina</label><input data-extra-qty type="number" min="0" step="0.01" value="${esc(x.qty??"")}" oninput="cloudFinanceCalc()"></div><div class="field"><label>Cena po jedinici (RSD)</label><input data-extra-price type="number" min="0" step="0.01" value="${esc(x.price??"")}" oninput="cloudFinanceCalc()"></div></div>
    <button class="btn small danger" type="button" onclick="cloudFinanceRemoveExtra(this)">Ukloni stavku</button>
  </div>`).join("");
}

async function cloudFinance(){
  stopPoll();
  try{
    if(!configured()){setup();return;}
    if(!state.auth){authScreen();return;}
    const [j,f,e]=await Promise.all([jobs(),financeRows(),operatingExpenseRows()]);
    state.jobs=j||[];state.finances=f||[];state.operatingExpenses=e||[];state.jobPayments=[];
    drawFinance();
  }catch(e){toast("Otvaranje Finansija PRO nije uspelo: "+e.message)}
}

function businessExpenseOpen(){
  const d=new Date().toISOString().slice(0,10);
  document.getElementById("title").textContent="Novi poslovni trošak";
  document.getElementById("screen").innerHTML=`<div class="section"><div class="row"><button class="btn" onclick="cloudFinance()">← Nazad na finansije</button></div><div class="card"><h2>Unos opšteg troška</h2><div class="field"><label>Datum</label><input id="be_date" type="date" value="${d}"></div><div class="field"><label>Kategorija</label><select id="be_category"><option>Gorivo</option><option>Alat i oprema</option><option>Parking i putarina</option><option>Telefon i internet</option><option>Zakup i računi</option><option>Marketing</option><option>Pomoćni radnik</option><option>Ostalo</option></select></div><div class="field"><label>Opis troška</label><input id="be_description" placeholder="Npr. gorivo za dnevne obilaske"></div><div class="field"><label>Iznos (RSD)</label><input id="be_amount" type="number" min="0.01" step="0.01" placeholder="0,00"></div><div class="field"><label>Napomena (opciono)</label><textarea id="be_note"></textarea></div><button class="btn primary" onclick="businessExpenseSave()">💾 Sačuvaj trošak</button></div></div>`;
}

async function businessExpenseSave(){
  try{
    const amount=Number(document.getElementById("be_amount")?.value)||0;
    if(amount<=0)throw Error("Unesi iznos veći od nule");
    const payload={team_code:team(),created_by:state.auth?.user?.id||null,expense_date:document.getElementById("be_date").value||new Date().toISOString().slice(0,10),category:document.getElementById("be_category").value,description:document.getElementById("be_description").value.trim(),amount,note:document.getElementById("be_note").value.trim()};
    await api("/rest/v1/business_expenses",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify(payload)});
    toast("Poslovni trošak je sačuvan i sinhronizovan.");cloudFinance();
  }catch(e){toast("Čuvanje troška nije uspelo: "+e.message)}
}

function financeBalance(record){
  const total=Number(record?.amount_charged)||0;
  const paid=Math.min(total,Number(record?.amount_paid)||0);
  return Math.max(0,total-paid);
}

function financePaymentStatus(record){
  const total=Number(record?.amount_charged)||0,paid=Math.min(total,Number(record?.amount_paid)||0);
  if(total<=0)return "NEMA CENE";
  if(paid<=0)return "NIJE PLAĆENO";
  if(paid+0.005>=total)return "PLAĆENO";
  return "DELIMIČNO PLAĆENO";
}

function drawFinance(){
  const jobsList=state.jobs||[],records=state.finances||[],expenses=state.operatingExpenses||[];
  const today=new Date(),monthKey=today.getFullYear()+"-"+String(today.getMonth()+1).padStart(2,"0"),todayKey=today.toISOString().slice(0,10),yearKey=String(today.getFullYear());
  const inPeriod=(r,k,n)=>String(r.work_date||r.expense_date||"").slice(0,n)===k;
  const daily=records.filter(r=>r.work_date===todayKey),current=records.filter(r=>inPeriod(r,monthKey,7)),yearly=records.filter(r=>inPeriod(r,yearKey,4));
  const expDaily=expenses.filter(r=>r.expense_date===todayKey),expMonth=expenses.filter(r=>r.expense_date?.slice(0,7)===monthKey),expYear=expenses.filter(r=>r.expense_date?.slice(0,4)===yearKey);
  const sumIncome=a=>a.reduce((s,r)=>s+(Number(r.amount_charged)||0),0),sumCost=a=>a.reduce((s,r)=>s+financeMaterialTotal(r),0),sumExpense=a=>a.reduce((s,r)=>s+(Number(r.amount)||0),0);
  const net=a=>sumIncome(a)-sumCost(a);
  const totalOutstanding=records.reduce((sum,r)=>sum+financeBalance(r),0);
  const dailyProfit=net(daily)-sumExpense(expDaily),monthProfit=net(current)-sumExpense(expMonth),yearProfit=net(yearly)-sumExpense(expYear),allProfit=net(records)-sumExpense(expenses);
  const monthBars=[];
  for(let back=5;back>=0;back--){const d=new Date(today.getFullYear(),today.getMonth()-back,1),key=d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0"),label=d.toLocaleDateString("sr-RS",{month:"short"});const rr=records.filter(x=>String(x.work_date||"").slice(0,7)===key),ee=expenses.filter(x=>String(x.expense_date||"").slice(0,7)===key);monthBars.push({label,value:net(rr)-sumExpense(ee)});}
  const peak=Math.max(1,...monthBars.map(x=>Math.abs(x.value)));
  document.getElementById("title").textContent="Helios — Finansije PRO";
  document.getElementById("screen").innerHTML=`<div class="section">
    <div class="row"><button class="btn" onclick="cloudFinanceBack()">← Nazad</button><button class="btn" onclick="cloudFinance()">↻ Osveži</button><button class="btn primary" onclick="businessExpenseOpen()">＋ Opšti trošak</button></div>
    <div class="card"><h2>Pregled poslovanja</h2>
      <div class="stat"><span>Današnja čista zarada</span><b>${money(dailyProfit)}</b></div>
      <div class="stat"><span>Prihod ovog meseca</span><b>${money(sumIncome(current))}</b></div>
      <div class="stat"><span>Materijal ovog meseca</span><b>${money(sumCost(current))}</b></div>
      <div class="stat"><span>Opšti troškovi ovog meseca</span><b>${money(sumExpense(expMonth))}</b></div>
      <div class="stat"><span>Čista zarada ovog meseca</span><b class="money">${money(monthProfit)}</b></div>
      <div class="stat"><span>Čista zarada ove godine</span><b>${money(yearProfit)}</b></div>
      <div class="stat"><span>Ukupna evidentirana čista zarada</span><b>${money(allProfit)}</b></div>
      <div class="stat"><span>Ukupno dugovanje klijent</span><b class="money">${money(totalOutstanding)}</b></div>
      <p class="hint">Čista zarada = naplaćeno − materijal po poslovima − opšti poslovni troškovi. Obračun uključuje samo evidentirane finansije.</p>
    </div>
    <div class="card"><h2>Trend čiste zarade — poslednjih 6 meseci</h2><div class="helios-chart">${monthBars.map(x=>`<div class="helios-bar-col"><b>${money(x.value)}</b><div class="helios-bar-track"><i style="height:${Math.max(3,Math.round(Math.abs(x.value)/peak*100))}%;${x.value<0?'background:#c66b72':''}"></i></div><small>${esc(x.label)}</small></div>`).join("")}</div><p class="hint">Grafikon koristi evidentirane prihode, materijal i opšte troškove. Mesec bez unosa prikazuje nulu.</p></div>
    <div class="card"><div class="split"><h2>Opšti poslovni troškovi</h2><button class="btn small primary" onclick="businessExpenseOpen()">＋ Dodaj</button></div>
      ${expenses.length?expenses.slice(0,30).map(e=>`<div class="listItem"><div class="main"><b>${esc(e.category||"Trošak")} · ${money(e.amount)}</b><small>${esc(e.expense_date||"")} · ${esc(e.description||"")} ${e.note?" · "+esc(e.note):""}</small></div></div>`).join(""):`<div class="empty">Još nema unetih opštih troškova.</div>`}
    </div>
    <div class="card"><h2>Nalozi — unos finansija</h2><p class="muted">Unesi naplaćenu cenu i stvarne troškove materijala za svaki posao.</p>
      ${jobsList.length?jobsList.map(j=>{const r=records.find(x=>x.job_id===j.id);return `<div class="listItem"><div class="main"><b>${esc(j.name)}</b><small>${esc(j.brand||"")} ${esc(j.model||"")} · ${esc(j.scheduled_date||j.created_at?.slice(0,10)||"")}</small>${r?`<span class="tag ${financeBalance(r)>0?"warn":"ok"}">${financePaymentStatus(r)} · Cena ${money(r.amount_charged)} · Plaćeno ${money(r.amount_paid||0)} · Dug ${money(financeBalance(r))}</span><small>Zarada po obračunu: ${money(Number(r.amount_charged)-financeMaterialTotal(r))}</small>`:`<span class="tag warn">NEMA UNOSA</span>`}</div><button class="btn small primary" onclick="cloudFinanceOpen('${j.id}')">${r?"Otvori":"Unesi"}</button></div>`}).join(""):`<div class="empty">Još nema servisnih naloga.</div>`}
    </div>
  </div>`;
}

function cloudFinanceBack(){
  state.financeJobId=null;
  dashboard();
  loadJobs();
}

async function cloudFinanceOpen(jobId){
  stopPoll();
  const job=(state.jobs||[]).find(j=>j.id===jobId);
  if(!job)return toast("Servisni nalog nije pronađen. Osveži listu.");
  const existing=(state.finances||[]).find(r=>r.job_id===jobId)||{};
  state.financeJobId=jobId;
  try{state.jobPayments=await jobPaymentRows(jobId)||[];}catch(e){state.jobPayments=[];toast("Učitavanje uplata nije uspelo: "+e.message)}
  const items=Array.isArray(existing.other_items)?existing.other_items:[];
  document.getElementById("title").textContent="Finansije naloga";
  document.getElementById("screen").innerHTML=`<div class="section">
    <div class="row"><button class="btn" onclick="cloudFinance()">← Nazad na finansije</button></div>
    <div class="card"><h2>${esc(job.name)}</h2><p class="muted">${esc(job.phone||"")} · ${esc(job.address||"")}</p><p>${esc(job.brand||"")} ${esc(job.model||"")}</p></div>
    <div class="card"><h2>Prihod</h2>
      <div class="field"><label>Datum izvedenog posla</label><input id="fin_date" type="date" value="${esc(existing.work_date||job.scheduled_date||new Date().toISOString().slice(0,10))}"></div>
      <div class="field"><label>Ukupna cena usluge / posla (RSD)</label><input id="fin_income" type="number" min="0" step="0.01" value="${esc(existing.amount_charged??"")}" oninput="cloudFinanceCalc()" placeholder="Npr. 18000"></div>
    </div>
    <div class="card"><h2>Materijal</h2><p class="hint">Unesi broj metara i cenu jednog metra. Helios sam računa ukupnu cenu svake stavke.</p>
      ${[['Bakarne cevi','fin_copper_m','fin_copper_p','copper_meters','copper_price'],['Kablovi','fin_cable_m','fin_cable_p','cable_meters','cable_price'],['Kondenz crevo','fin_hose_m','fin_hose_p','hose_meters','hose_price']].map(([label,mid,pid,mf,pf])=>`<h3>${label}</h3><div class="two"><div class="field"><label>Broj metara</label><input id="${mid}" type="number" min="0" step="0.01" value="${esc(existing[mf]??"")}" oninput="cloudFinanceCalc()"></div><div class="field"><label>Cena po metru (RSD)</label><input id="${pid}" type="number" min="0" step="0.01" value="${esc(existing[pf]??"")}" oninput="cloudFinanceCalc()"></div></div>`).join("")}
    </div>
    <div class="card"><div class="split"><h2>Ostali materijal</h2><button class="btn small" onclick="cloudFinanceAddExtra()">+ Dodaj stavku</button></div><div id="fin_extras">${financeItemsHTML(items)}</div></div>
    <div class="card"><h2>Obračun</h2>
      <div class="stat"><span>Bakarne cevi</span><b id="fin_copper_total">0,00 RSD</b></div>
      <div class="stat"><span>Kablovi</span><b id="fin_cable_total">0,00 RSD</b></div>
      <div class="stat"><span>Kondenz crevo</span><b id="fin_hose_total">0,00 RSD</b></div>
      <div class="stat"><span>Ostali materijal</span><b id="fin_extra_total">0,00 RSD</b></div>
      <div class="stat"><span>Ukupan trošak materijala</span><b id="fin_material_total" class="money">0,00 RSD</b></div>
      <div class="stat"><span>Ukupna cena posla</span><b id="fin_income_total">0,00 RSD</b></div>
      <div class="stat"><span>ZARADA OD POSLA</span><b id="fin_profit" class="money">0,00 RSD</b></div>
      <p class="hint">Ovo je zarada nakon oduzimanja unetog materijala. Ako imaš dodatne troškove (gorivo, parking, pomoćni radnik), možemo ih dodati kao posebne stavke.</p>
    </div>
    <div class="card"><h2>Uplate mušterije</h2>
      ${existing.id?`<div class="stat"><span>Ukupna cena</span><b>${money(existing.amount_charged)}</b></div><div class="stat"><span>Ukupno plaćeno</span><b>${money(existing.amount_paid||0)}</b></div><div class="stat"><span>Preostalo dugovanje</span><b class="money">${money(financeBalance(existing))}</b></div><p><span class="tag ${financeBalance(existing)>0?"warn":"ok"}">${financePaymentStatus(existing)}</span></p>
      <h3>Istorija uplata</h3>${state.jobPayments.length?state.jobPayments.map(p=>`<div class="listItem"><div class="main"><b>${money(p.amount)}</b><small>${esc(p.payment_date||"")}${p.note?" · "+esc(p.note):""}</small></div></div>`).join(""):`<p class="muted">Još nema evidentiranih pojedinačnih uplata.</p>`}
      ${financeBalance(existing)>0?`<div class="two"><div class="field"><label>Datum uplate</label><input id="pay_date" type="date" value="${new Date().toISOString().slice(0,10)}"></div><div class="field"><label>Iznos uplate (RSD)</label><input id="pay_amount" type="number" min="0.01" max="${financeBalance(existing)}" step="0.01" placeholder="0,00"></div></div><div class="field"><label>Napomena (opciono)</label><input id="pay_note" placeholder="Gotovina, uplata na račun..."></div><button class="btn primary" onclick="cloudPaymentSave()">＋ Evidentiraj uplatu</button>`:`<p class="hint">${Number(existing.amount_charged)>0?"Ovaj posao je u potpunosti plaćen.":"Unesi i sačuvaj ukupnu cenu posla da bi mogao da evidentiraš uplate."}</p>`}`:`<p class="hint">Prvo sačuvaj ukupnu cenu i troškove ovog posla. Zatim ćeš ovde moći da evidentiraš jednu ili više uplata.</p>`}
    </div>
    <div class="card"><div class="field"><label>Napomena</label><textarea id="fin_note" placeholder="Dodatne napomene">${esc(existing.note||"")}</textarea></div><button class="btn primary" onclick="cloudFinanceSave()">💾 Sačuvaj finansije</button></div>
  </div>`;
  cloudFinanceCalc();
}

async function cloudPaymentSave(){
  try{
    const jobId=state.financeJobId;
    const record=(state.finances||[]).find(r=>r.job_id===jobId);
    if(!jobId||!record?.id)throw Error("Prvo sačuvaj finansije ovog posla");
    const amount=Number(document.getElementById("pay_amount")?.value)||0;
    const balance=financeBalance(record);
    if(amount<=0)throw Error("Unesi iznos veći od nule");
    if(amount>balance+0.005)throw Error("Uplata ne može biti veća od preostalog dugovanja");
    const payload={job_id:jobId,team_code:team(),created_by:state.auth?.user?.id||null,payment_date:document.getElementById("pay_date")?.value||new Date().toISOString().slice(0,10),amount,note:document.getElementById("pay_note")?.value.trim()||""};
    await api("/rest/v1/service_payments",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify(payload)});
    toast("Uplata je sačuvana.");
    const [f,p]=await Promise.all([financeRows(),jobPaymentRows(jobId)]);
    state.finances=f||[];state.jobPayments=p||[];
    await cloudFinanceOpen(jobId);
  }catch(e){toast("Čuvanje uplate nije uspelo: "+e.message)}
}

function cloudFinanceAddExtra(){
  const el=document.getElementById("fin_extras");
  if(!el)return;
  el.insertAdjacentHTML("beforeend",financeItemsHTML([{name:"",qty:"",price:""}]));
  cloudFinanceCalc();
}

function cloudFinanceRemoveExtra(btn){
  btn.closest("[data-extra-row]")?.remove();
  cloudFinanceCalc();
}

function cloudFinanceReadExtras(){
  return [...document.querySelectorAll("#fin_extras [data-extra-row]")].map(row=>({
    name:row.querySelector("[data-extra-name]")?.value.trim()||"",
    qty:Number(row.querySelector("[data-extra-qty]")?.value)||0,
    price:Number(row.querySelector("[data-extra-price]")?.value)||0
  })).filter(x=>x.name||x.qty||x.price);
}

function cloudFinanceCalc(){
  const val=id=>Number(document.getElementById(id)?.value)||0;
  const copper=val("fin_copper_m")*val("fin_copper_p");
  const cable=val("fin_cable_m")*val("fin_cable_p");
  const hose=val("fin_hose_m")*val("fin_hose_p");
  const extra=cloudFinanceReadExtras().reduce((s,x)=>s+x.qty*x.price,0);
  const cost=copper+cable+hose+extra;
  const income=val("fin_income");
  const fmt=n=>money(n);
  for(const [id,n] of [["fin_copper_total",copper],["fin_cable_total",cable],["fin_hose_total",hose],["fin_extra_total",extra],["fin_material_total",cost],["fin_income_total",income],["fin_profit",income-cost]]){
    const el=document.getElementById(id);if(el)el.textContent=fmt(n);
  }
}

async function cloudFinanceSave(){
  try{
    const jobId=state.financeJobId;
    if(!jobId)throw Error("Nije izabran servisni nalog");
    const val=id=>Number(document.getElementById(id)?.value)||0;
    const payload={
      job_id:jobId,
      team_code:team(),
      created_by:state.auth?.user?.id||null,
      work_date:document.getElementById("fin_date").value||new Date().toISOString().slice(0,10),
      amount_charged:val("fin_income"),
      copper_meters:val("fin_copper_m"),copper_price:val("fin_copper_p"),
      cable_meters:val("fin_cable_m"),cable_price:val("fin_cable_p"),
      hose_meters:val("fin_hose_m"),hose_price:val("fin_hose_p"),
      other_items:cloudFinanceReadExtras(),
      note:document.getElementById("fin_note").value.trim(),
      updated_at:new Date().toISOString()
    };
    if(payload.amount_charged<0)throw Error("Naplaćena cena ne može biti negativna");
    await api("/rest/v1/service_finances?on_conflict=job_id",{
      method:"POST",
      headers:{Prefer:"resolution=merge-duplicates,return=representation"},
      body:JSON.stringify(payload)
    });
    toast("Finansije su sačuvane!");
    state.financeJobId=null;
    cloudFinance();
  }catch(e){toast("Čuvanje finansija nije uspelo: "+e.message);}
}

/* UČITAVANJE NALOGA */

async function loadJobs(){

  try{

    if(!configured()){
      setup();
      return;
    }

    if(!state.auth){
      authScreen();
      return;
    }

    if(!navigator.onLine){state.jobs=mergeQueuedJobs(readCachedJobs());drawJobs();return;}
    state.jobs=await jobs();cacheJobs(state.jobs);state.jobs=mergeQueuedJobs(state.jobs);drawJobs();
    if(readOfflineQueue().length)syncOfflineQueue().catch(err=>console.warn("HELIOS sync:",err));

  }catch(e){
    if(!navigator.onLine||/fetch|network|failed to fetch|load failed/i.test(e.message||"")){
      state.jobs=mergeQueuedJobs(readCachedJobs());drawJobs();
    }else toast("Cloud: "+e.message);
  }
}

/* KREIRANJE SERVISA + PUSH OBAVEŠTENJE */

async function cloudCreateJob(){

  try{

    const j={

      name:document.getElementById("j_name").value.trim(),

      phone:document.getElementById("j_phone").value.trim(),

      address:document.getElementById("j_address").value.trim(),

      maps_url:document.getElementById("j_maps").value.trim(),

      brand:document.getElementById("j_brand").value,

      model:document.getElementById("j_model").value.trim(),

      symptom:document.getElementById("j_symptom").value.trim(),

      note:document.getElementById("j_note").value.trim(),

      scheduled_date:document.getElementById("j_date").value||null,

      scheduled_time:document.getElementById("j_time").value||null,

      photo:window._heliosCloudPhoto||null,

      status:"novo"

    };

    if(!j.name||!j.phone)
      return toast("Unesi ime i telefon");

    // Prvo se servis sigurno upisuje u bazu.
    const created=await createJob(j);
    const newJob=Array.isArray(created)?created[0]:created;

    window._heliosCloudPhoto=null;

    // Zatim se traži slanje Push obaveštenja Bobijevim uređajima.
    let pushMessage="";

    if(newJob?.id){

      try{

        const pushResponse=await fetch(
          state.config.url.replace(/\/$/,"")+"/functions/v1/send-push",
          {
            method:"POST",
            headers:{
              apikey:state.config.anonKey,
              Authorization:"Bearer "+state.auth.access_token,
              "Content-Type":"application/json"
            },
            body:JSON.stringify({job_id:newJob.id})
          }
        );

        const pushText=await pushResponse.text();
        let pushData;

        try{
          pushData=pushText?JSON.parse(pushText):null;
        }catch{
          pushData={message:pushText};
        }

        if(!pushResponse.ok){
          console.error("Push slanje nije uspelo:",pushData);
          pushMessage=" Servis je sačuvan, ali Push obaveštenje nije poslato: "+
            (pushData?.error||pushData?.message||"HTTP "+pushResponse.status);
        }else if(Number(pushData?.sent||0)===0){
          pushMessage=" Servis je sačuvan, ali Bobijev uređaj još nije registrovan za Push.";
        }

      }catch(pushError){

        console.error("Push mrežna greška:",pushError);
        pushMessage=" Servis je sačuvan, ali slanje obaveštenja nije uspelo.";

      }

    }else{

      pushMessage=" Servis je sačuvan, ali server nije vratio ID naloga za Push.";

    }

    toast("Servis poslat Bobiju."+pushMessage);

    await loadJobs();

  }catch(e){
    if(!navigator.onLine||/fetch|network|failed to fetch|load failed/i.test(e.message||"")){
      const j={name:document.getElementById("j_name")?.value.trim()||"",phone:document.getElementById("j_phone")?.value.trim()||"",address:document.getElementById("j_address")?.value.trim()||"",maps_url:document.getElementById("j_maps")?.value.trim()||"",brand:document.getElementById("j_brand")?.value||"",model:document.getElementById("j_model")?.value.trim()||"",symptom:document.getElementById("j_symptom")?.value.trim()||"",note:document.getElementById("j_note")?.value.trim()||"",scheduled_date:document.getElementById("j_date")?.value||null,scheduled_time:document.getElementById("j_time")?.value||null,status:"novo",id:"local-"+crypto.randomUUID(),_pendingSync:true,_localOnly:true,created_at:new Date().toISOString()};
      if(!j.name||!j.phone)return toast("Unesi ime i telefon");
      // Fotografija se ne stavlja u red zbog ograničenja lokalnog prostora; može se dodati nakon sinhronizacije.
      queueOffline({kind:"create",job:j});toast("Servis je sačuvan na ovom uređaju i čeka internet. Fotografiju dodaj nakon sinhronizacije.");
    }else toast("Slanje nije uspelo: "+e.message);
  }
}

/* PROMENA STATUSA */

async function cloudStatus(id,status){

  try{

    const job=(state.jobs||[]).find(x=>x.id===id);
    if(!job)throw Error("Servisni nalog nije pronađen");

    // Prvo upiši mušteriju i servisnu istoriju, pa tek onda označi nalog završenim.
    if(status==="zavrseno"&&window.heliosNewCustomerFromCloud){
      let reportData={};
      try{
        const report=await getReport(id);
        reportData=report?.report_data||{};
      }catch(reportError){
        console.warn("Zapisnik nije dostupan; čuvaju se osnovni podaci naloga.",reportError);
      }
      await window.heliosNewCustomerFromCloud(job,reportData);
    }

    await updateJob(id,{
      status,
      updated_at:new Date().toISOString()
    });

    toast(status==="zavrseno"?"Servis je završen i prebačen u Korisnike.":"Status servisa je promenjen.");
    await loadJobs();

  }catch(e){
    if(!navigator.onLine||/fetch|network|failed to fetch|load failed/i.test(e.message||"")){
      queueOffline({kind:"update",id,patch:{status,updated_at:new Date().toISOString()}});
      toast("Promena statusa je sačuvana offline i čeka sinhronizaciju.");
    }else toast("Status nije promenjen: "+e.message);
  }
}

/* DODAVANJE U KORISNIKE */

async function cloudImport(id){

  try{
    const j=(state.jobs||[]).find(x=>x.id===id);
    if(!j||!window.heliosNewCustomerFromCloud)return;
    let reportData={};
    try{
      const report=await getReport(id);
      reportData=report?.report_data||{};
    }catch(e){}
    await window.heliosNewCustomerFromCloud(j,reportData);
    toast("Klijent i servisna istorija su upisani u Korisnike.");
  }catch(e){
    toast("Dodavanje u Korisnike nije uspelo: "+e.message);
  }
}

/* FOTOGRAFIJE */

async function cloudPhoto(inp){

  const f=inp.files?.[0];

  if(!f)return;

  try{

    window._heliosCloudPhoto=await resizeCloud(f);

    document.getElementById("j_photo_prev").innerHTML=`
      <img style="max-width:180px;border-radius:10px;margin-top:8px" src="${window._heliosCloudPhoto}">
    `;

  }catch(e){

    toast("Fotografija nije učitana");

  }
}

function resizeCloud(file){

  return new Promise((res,rej)=>{

    const r=new FileReader();

    r.onload=()=>{

      const img=new Image();

      img.onload=()=>{

        const max=1200;

        const scale=Math.min(1,max/Math.max(img.width,img.height));

        const c=document.createElement("canvas");

        c.width=Math.round(img.width*scale);
        c.height=Math.round(img.height*scale);

        c.getContext("2d").drawImage(img,0,0,c.width,c.height);

        res(c.toDataURL("image/jpeg",.72));

      };

      img.onerror=rej;
      img.src=r.result;

    };

    r.onerror=rej;
    r.readAsDataURL(file);

  });
}

/* ČUVANJE CLOUD PODEŠAVANJA */

function cloudSaveConfig(){

  const url=document.getElementById("c_url").value.trim();

  const anonKey=document.getElementById("c_key").value.trim();

  if(!url||!anonKey)
    return toast("Unesi oba podatka");

  localStorage.setItem(
    CFG_KEY,
    JSON.stringify({url,anonKey})
  );

  state.config={url,anonKey};

  toast("Cloud podešavanje sačuvano");

  cloudScreen();
}

/* PROMENA LOZINKE */

function recoveryScreen(token){

  state.recoveryToken=token;

  document.getElementById("title").textContent="Promena lozinke";

  document.getElementById("screen").innerHTML=`

    <div class="section">

      <div class="card">

        <h2>Nova lozinka</h2>

        <p class="muted">Unesi novu lozinku dva puta.</p>

        <div class="field">
          <label>Nova lozinka</label>
          <input id="new_pass" type="password" autocomplete="new-password">
        </div>

        <div class="field">
          <label>Ponovi novu lozinku</label>
          <input id="new_pass2" type="password" autocomplete="new-password">
        </div>

        <button class="btn primary" onclick="cloudSetPassword()">Sačuvaj novu lozinku</button>

      </div>

    </div>

  `;

  window.cloudSetPassword=async()=>{

    const p=document.getElementById("new_pass").value;

    const p2=document.getElementById("new_pass2").value;

    if(p.length<6)
      return toast("Lozinka mora imati najmanje 6 karaktera");

    if(p!==p2)
      return toast("Lozinke se ne poklapaju");

    try{

      const r=await fetch(
        state.config.url.replace(/\/$/,"")+"/auth/v1/user",
        {
          method:"PUT",
          headers:{
            apikey:state.config.anonKey,
            Authorization:"Bearer "+state.recoveryToken,
            "Content-Type":"application/json"
          },
          body:JSON.stringify({password:p})
        }
      );

      const txt=await r.text();

      let d;

      try{d=txt?JSON.parse(txt):null}
      catch{d=txt}

      if(!r.ok)
        throw Error(d?.message||d?.msg||d?.error_description||d?.error||txt);

      state.recoveryToken=null;

      history.replaceState(null,"",location.pathname+location.search);

      authScreen();

      toast("Lozinka je promenjena. Prijavi se novom lozinkom.");

    }catch(e){

      toast("Promena lozinke: "+e.message);

    }

  };
}

/* POTVRDA PRIJAVE PREKO EMAIL LINKA */

async function consumeAuthHash(){

  const hash=new URLSearchParams(location.hash.replace(/^#/,""));

  const access=hash.get("access_token");

  if(!access)return false;

  const type=hash.get("type");

  if(type==="recovery"){
    recoveryScreen(access);
    return true;
  }

  try{

    state.config=cfg();

    if(!state.config?.url||!state.config?.anonKey){
      authScreen();
      return true;
    }

    const r=await fetch(
      state.config.url.replace(/\/$/,"")+"/auth/v1/user",
      {
        headers:{
          apikey:state.config.anonKey,
          Authorization:"Bearer "+access
        }
      }
    );

    const txt=await r.text();

    let user;

    try{user=txt?JSON.parse(txt):null}
    catch{user=null}

    if(!r.ok)
      throw Error(user?.message||user?.msg||"Sesija nije potvrđena");

    saveAuth({

      access_token:access,

      refresh_token:hash.get("refresh_token")||"",

      expires_in:Number(hash.get("expires_in")||3600),

      expires_at:hash.get("expires_at")?
        Number(hash.get("expires_at")):
        Math.floor(Date.now()/1000)+Number(hash.get("expires_in")||3600),

      token_type:hash.get("token_type")||"bearer",

      user,

      team_code:user?.user_metadata?.team_code||""

    });

    history.replaceState(null,"",location.pathname+location.search);

    dashboard();

    await loadJobs();

    return true;

  }catch(e){

    history.replaceState(null,"",location.pathname+location.search);

    toast("Sesija: "+e.message);

    authScreen();

    return true;

  }
}

/* POKRETANJE CLOUD-A */

async function cloudScreen(){

  if(!configured())
    return setup();

  if(await consumeAuthHash())
    return;

  if(!state.auth)
    return authScreen();

  dashboard();
  try{
    const n=await window.heliosSyncCustomersFromCloud?.();
    if(n)console.info("HELIOS: preuzeto izmenjenih kartona:",n);
  }catch(e){console.warn("HELIOS customer sync:",e.message)}

}

/* PROMENA ULOGE */

function cloudRole(r){

  state.role=r;

  localStorage.setItem(ROLE_KEY,r);

  dashboard();

}

/* OSVEŽAVANJE */

async function cloudRefresh(){
  try{await window.heliosSyncCustomersFromCloud?.();}catch(e){toast("Sinhronizacija kartona: "+e.message)}
  if(navigator.onLine)await syncOfflineQueue();
  await loadJobs();
}

/* ODJAVA */

function cloudLogout(){

  clearAuth();

  stopPoll();

  authScreen();

}

/* AUTOMATSKO OSVEŽAVANJE SERVISA */

function startPoll(){

  stopPoll();

  pollTimer=setInterval(()=>{

    if(document.visibilityState==="visible"){
      loadJobs();
    }

  },10000);

}

function stopPoll(){

  if(pollTimer){
    clearInterval(pollTimer);
    pollTimer=null;
  }

}

/* OBAVEŠTENJA — REGISTRACIJA UREĐAJA */

async function cloudNotify(){

  try {

    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      return toast("Ovaj uređaj ne podržava Push obaveštenja");
    }

    if (!("Notification" in window)) {
      return toast("Obaveštenja nisu podržana");
    }

    if (!state.auth?.user?.id) {
      return toast("Prvo se prijavi u Helios");
    }

    const permission = await Notification.requestPermission();

    if (permission !== "granted") {
      return toast("Dozvola za obaveštenja nije odobrena");
    }

    const registration = await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      const padding = "=".repeat((4 - VAPID_PUBLIC_KEY.length % 4) % 4);
      const base64 = (VAPID_PUBLIC_KEY + padding)
        .replace(/-/g, "+")
        .replace(/_/g, "/");

      const raw = atob(base64);
      const applicationServerKey = Uint8Array.from(
        raw,
        c => c.charCodeAt(0)
      );

      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey
      });
    }

    await api(
      "/rest/v1/push_subscriptions?on_conflict=user_id",
      {
        method: "POST",
        headers: {
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          user_id: state.auth.user.id,
          team_code: team(),
          subscription: subscription.toJSON()
        })
      }
    );

    toast("Uređaj je registrovan za Push obaveštenja!");

  } catch (e) {
    console.error("Push registracija:", e);
    toast("Push greška: " + e.message);
  }
}

/* JAVNE FUNKCIJE */

window.dispatcher=cloudScreen;

window.cloudSetup=setup;
window.cloudSaveConfig=cloudSaveConfig;

window.cloudLogin=async()=>{

  try{

    const email=document.getElementById("cl_email").value.trim();

    const password=document.getElementById("cl_pass").value;

    const teamCode=document.getElementById("cl_team").value.trim();

    await login(email,password,teamCode);

    state.offlineQueue=readOfflineQueue();
    dashboard();

    await loadJobs();
    await window.heliosSyncCustomersFromCloud?.();

  }catch(e){

    toast("Prijava: "+e.message);

  }

};

window.cloudSignup=async()=>{

  try{

    const email=document.getElementById("cl_email").value.trim();

    const password=document.getElementById("cl_pass").value;

    const teamCode=document.getElementById("cl_team").value.trim();

    if(password.length<6)
      return toast("Lozinka mora imati najmanje 6 karaktera");

    const d=await signup(email,password,teamCode);

    if(!d.access_token)
      return toast("Nalog je napravljen. Potvrdi email pa se prijavi.");

    state.offlineQueue=readOfflineQueue();
    dashboard();

    await loadJobs();
    await window.heliosSyncCustomersFromCloud?.();

  }catch(e){

    toast("Registracija: "+e.message);

  }

};

window.heliosCloudSyncCustomers=syncCustomerRecords;
window.cloudCreateJob=cloudCreateJob;
window.cloudDeleteJob=deleteJob;
window.cloudPhoto=cloudPhoto;
window.cloudStatus=cloudStatus;
window.calendarShift=calendarShift;
window.calendarCurrent=calendarCurrent;
window.cloudImport=cloudImport;
window.cloudRole=cloudRole;
window.cloudRefresh=cloudRefresh;
window.cloudLogout=cloudLogout;
window.cloudNotify=cloudNotify;
window.cloudDashboard=dashboard;
window.cloudFinance=cloudFinance;
window.cloudOfflineOpen=cloudOfflineOpen;
window.cloudOfflineSyncNow=cloudOfflineSyncNow;
window.businessExpenseOpen=businessExpenseOpen;
window.businessExpenseSave=businessExpenseSave;
window.cloudFinanceBack=cloudFinanceBack;
window.cloudFinanceOpen=cloudFinanceOpen;
window.cloudPaymentSave=cloudPaymentSave;
window.cloudFinanceAddExtra=cloudFinanceAddExtra;
window.cloudFinanceRemoveExtra=cloudFinanceRemoveExtra;
window.cloudFinanceCalc=cloudFinanceCalc;
window.cloudFinanceSave=cloudFinanceSave;
window.serviceReportOpen=serviceReportOpen;
window.serviceReportPhotos=serviceReportPhotos;
window.removeServiceReportPhoto=removeServiceReportPhoto;
window.clearServiceSignature=clearServiceSignature;
window.serviceReportSave=serviceReportSave;
window.serviceReportPrint=serviceReportPrint;
window.plannerTodayList=plannerTodayList;
window.guaranteesOpen=guaranteesOpen;
window.routesOpen=routesOpen;
window.routeOptimize=routeOptimize;
window.routeSaveCurrent=routeSaveCurrent;
window.routeReorder=routeReorder;
window.routeSetStopStatus=routeSetStopStatus;
window.routeStart=routeStart;
window.routeFinish=routeFinish;
window.routeAddScheduled=routeAddScheduled;
window.routeDemoOpen=routeDemoOpen;
window.routeDemoReset=routeDemoReset;
window.routeDemoExit=routeDemoExit;
window.guaranteeSave=guaranteeSave;

})();
