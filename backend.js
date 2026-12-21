"use strict";
const config=window.KINDER_CONFIG||{};
const connected=!!(config.url&&config.publishableKey&&window.supabase);
const db=connected?window.supabase.createClient(config.url,config.publishableKey,{auth:{flowType:"pkce",persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}):null;
const BUCKET="kinder-photos";
const demoRecords=[
{id:"demo1",date:"2024",activity:"Materiais para educação neuromotora",category:"Atividades práticas",caption:"Exemplo de registro de materiais educativos e recursos para coordenação motora.",url:"assets/demo1.jpg"},
{id:"demo2",date:"2025-03-15",activity:"Planejamento acadêmico",category:"Reuniões",caption:"Exemplo de organização dos materiais e planejamento coletivo de atividades.",url:"assets/demo2.jpg"},
{id:"demo3",date:"2026-05",activity:"Preparação de atividades",category:"Atividades práticas",caption:"Exemplo de organização de uma atividade de estimulação e coordenação.",url:"assets/demo3.jpg"}];
const unwrap=({data,error})=>{if(error)throw Error(error.message);return data};
async function getSessionInfo(){
 if(!db)return {signedIn:false,admin:false,configured:false};
 const {data,error}=await db.auth.getSession();if(error)throw Error(error.message);
 if(!data.session)return {signedIn:false,admin:false,configured:true};
 const admin=unwrap(await db.rpc("kinder_is_admin"));
 return {signedIn:true,admin,configured:true,email:data.session.user.email};
}
async function signInGoogle(){
 if(!db)throw Error("A integração com o Supabase ainda não foi configurada.");
 const target=new URL("./",location.href);target.search="?admin=1";
 unwrap(await db.auth.signInWithOAuth({provider:"google",options:{redirectTo:target.href,queryParams:{prompt:"select_account"}}}));
}
async function signOutGoogle(){if(db)unwrap(await db.auth.signOut());location.href="?admin=1"}
async function getRecords(admin=false){
 if(!db){if(admin)throw Error("Armazenamento ainda não configurado.");return {records:demoRecords,demo:true}}
 if(admin&&!(await getSessionInfo()).admin)throw Error("Acesso não autorizado.");
 const records=[];const size=200;
 for(let offset=0;;offset+=size){
  let q=db.from("kinder_records").select("id,date,activity,category,caption,status,consent,photo_key").order("date").order("id").range(offset,offset+size-1);
  if(!admin)q=q.eq("status","published").eq("consent",true);
  const rows=unwrap(await q);records.push(...rows);if(rows.length<size)break;
 }
 if(!admin&&!records.length)return {records:demoRecords,demo:true};
 for(let i=0;i<records.length;i+=100){
  const batch=records.slice(i,i+100);
  const signed=unwrap(await db.storage.from(BUCKET).createSignedUrls(batch.map(r=>r.photo_key),900));
  const map=new Map(signed.map(s=>[s.path,s.signedUrl]));for(const r of batch)r.url=map.get(r.photo_key)||"";
 }
 return {records,demo:false}
}
async function recordById(id){return unwrap(await db.from("kinder_records").select("id,photo_key").eq("id",id).single())}
async function normalizeJPEG(blob){
 if(blob.type==="image/jpeg")return blob;
 const image=await createImageBitmap(blob),canvas=document.createElement("canvas");
 const scale=Math.min(1,1800/Math.max(image.width,image.height));canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
 const ctx=canvas.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);image.close();
 return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error("Imagem inválida.")),"image/jpeg",.86))
}
async function mutateRecord(meta,blob,id){
 if(!db||!(await getSessionInfo()).admin)throw Error("Acesso não autorizado.");
 if(typeof meta.date!=="string"||!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(meta.date))throw Error("Data inválida.");
 if(meta.date.length===10){const d=new Date(meta.date+"T00:00:00Z");if(!Number.isFinite(d.valueOf())||d.toISOString().slice(0,10)!==meta.date)throw Error("Dia inválido.")}
 const fields={date:meta.date,activity:meta.activity.trim(),category:(meta.category||"").trim(),caption:meta.caption.trim(),status:meta.status,consent:meta.consent===true};
 const recordId=id||crypto.randomUUID(),prior=id?await recordById(id):null;
 let key=prior?.photo_key;
 if(blob){blob=await normalizeJPEG(blob);key=recordId+"/"+crypto.randomUUID()+".jpg";unwrap(await db.storage.from(BUCKET).upload(key,blob,{contentType:"image/jpeg",cacheControl:"60",upsert:false}));}
 if(!key)throw Error("Selecione uma imagem.");
 try{
   const result=id?await db.from("kinder_records").update({...fields,photo_key:key}).eq("id",id).select("id").single():await db.from("kinder_records").insert({...fields,id:recordId,photo_key:key}).select("id").single();
   unwrap(result);
 }catch(e){if(blob)await db.storage.from(BUCKET).remove([key]);throw e;}
 if(prior&&prior.photo_key!==key){const {error}=await db.storage.from(BUCKET).remove([prior.photo_key]);if(error)console.warn("A foto anterior deve ser removida pelo administrador.");}
 return {ok:true,id:recordId}
}
async function api(path,options){
 if(path==="/api/session")return getSessionInfo();
 if(path==="/api/records"&&!options)return getRecords(false);
 if(path==="/api/admin/records")return getRecords(true);
 if(path.startsWith("/api/records")&&options){
   const id=path.split("/")[3];
   if(options.method==="DELETE"){if(!db||!(await getSessionInfo()).admin)throw Error("Acesso não autorizado.");const old=await recordById(id);unwrap(await db.from("kinder_records").delete().eq("id",id).select("id").single());unwrap(await db.storage.from(BUCKET).remove([old.photo_key]));return {ok:true}}
   const f=options.body;return mutateRecord(JSON.parse(f.get("metadata")),f.get("photo"),id);
 }
 throw Error("Operação não disponível.");
}
