import { get, put, list } from '@vercel/blob';
import { randomBytes, scryptSync, createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolveDevice } from '../dist/device-match.js';
const names=[...new Set(createRequire(import.meta.url)('../dist/assets/models.json').map(row=>row[0]))];
const known=new Set(names);
const root='hifi-v1/';
const hash=x=>createHash('sha256').update(x).digest('hex');
const sign=x=>createHmac('sha256',process.env.BLOB_READ_WRITE_TOKEN).update('forum-v1/'+x).digest('base64url');
function token(data){
  const value=Buffer.from(JSON.stringify(data)).toString('base64url');
  return value+'.'+sign(value);
}
function unpack(raw){
  const [value,mac]=String(raw||'').split('.');
  if(!value||!mac||mac!==sign(value))return null;
  try{const data=JSON.parse(Buffer.from(value,'base64url'));return data.until>Date.now()?data:null;}catch{return null;}
}
function fail(code,message){throw Object.assign(new Error(message),{forumStatus:code});}
async function read(path){
  const response=await get(path,{access:'private',useCache:false});
  if(!response||response.statusCode===404)return null;
  if(response.statusCode!==200)throw Error('storage read failed');
  return {value:await new Response(response.stream).json(),etag:response.blob.etag};
}
async function write(path,data,previous){
  return put(path,JSON.stringify(data),{access:'private',addRandomSuffix:false,
    contentType:'application/json',...(previous?{allowOverwrite:true,ifMatch:previous.etag}:{allowOverwrite:false})});
}
const conflicted=e=>/already exists|precondition|condition failed/i.test(e.name+' '+e.message);
function publicReview(row,user){
  return {name:row.name,score:row.score,text:row.text,date:row.date,mine:row.user===user};
}
function summary(model,rows){
  const total=rows.reduce((v,r)=>v+r.score,0);
  return {model,count:rows.length,score:rows.length?Math.round(total/rows.length*10)/10:null,
    latest:rows.reduce((v,r)=>Math.max(v,r.date),0)};
}
let boardCache;
async function board(){
  if(boardCache?.until>Date.now())return boardCache.data;
  const files=[];let cursor;
  do{
    const page=await list({prefix:root+'models/',limit:1000,cursor});
    files.push(...page.blobs);cursor=page.hasMore?page.cursor:undefined;
  }while(cursor);
  const result=[];
  for(let start=0;start<files.length;start+=12){
    const records=await Promise.all(files.slice(start,start+12).map(f=>read(f.pathname)));
    for(const doc of records)if(doc?.value.rows.length)result.push(summary(doc.value.model,doc.value.rows));
  }
  boardCache={data:result,until:Date.now()+15000};return result;
}
function sessionCookie(res,value,days){res.setHeader('Set-Cookie','xf_session='+value+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+86400*days);}
export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store');
  try{
    if(!process.env.BLOB_READ_WRITE_TOKEN)fail(503,'社区服务暂时不可用');
    const cookie=(req.headers.cookie||'').match(/(?:^|;\s*)xf_session=([^;]+)/)?.[1];
    const login=unpack(cookie);
    const user=login?.kind==='account'?login:null;
    if(req.method==='GET'){
      if(req.query.action==='session')return res.json({name:user?.name||null});
      if(req.query.action==='board')return res.json({models:await board()});
      const model=req.query.model;
      if(!known.has(model))fail(404,'没有这个型号');
      const doc=await read(root+'models/'+hash(model)+'.json');
      const rows=doc?.value.rows||[];
      return res.json({...summary(model,rows),reviews:rows.map(r=>publicReview(r,user?.id)).sort((a,b)=>b.date-a.date)});
    }
    if(req.method!=='POST')fail(405,'不支持此请求');
    const origin=req.headers.origin;
    if(!origin||new URL(origin).host!==req.headers.host)fail(403,'请求来源无效');
    if(!req.headers['content-type']?.includes('application/json'))fail(415,'需要 JSON');
    const b=req.body||{};
    if(b.action==='logout'){sessionCookie(res,'',0);return res.json({ok:true});}
    if(b.action==='login'||b.action==='register'){
      const name=String(b.name||'').normalize('NFKC').trim();
      if(!/^[\p{L}\p{N}_-]{2,20}$/u.test(name)||typeof b.password!=='string'||b.password.length<8||b.password.length>100)fail(400,'昵称需 2–20 个字，密码需 8–100 位');
      const id=hash(name.toLowerCase()),path=root+'accounts/'+id+'.json';
      let account=(await read(path))?.value;
      if(b.action==='register'){
        if(account)fail(409,'这个昵称已被注册');
        const salt=randomBytes(16).toString('hex');
        account={name,salt,digest:scryptSync(b.password,salt,64).toString('hex')};
        try{await write(path,account);}catch(e){if(conflicted(e))fail(409,'这个昵称已被注册');throw e;}
      }else if(!account||!timingSafeEqual(scryptSync(b.password,account.salt,64),Buffer.from(account.digest,'hex')))fail(401,'昵称或密码有误');
      sessionCookie(res,token({kind:'account',id,name:account.name,until:Date.now()+30*86400000}),30);
      return res.json({name:account.name});
    }
    if(!user)fail(401,'请先登录');
    if(!known.has(b.model))fail(400,'请选择收录的耳机型号');
    if(b.action==='connect'){
      if(resolveDevice(b.label,names)!==b.model)fail(422,'设备名称无法唯一匹配此型号');
      return res.json({proof:token({kind:'device',id:user.id,model:b.model,until:Date.now()+5*60000})});
    }
    if(!['review','delete'].includes(b.action))fail(400,'未知操作');
    if(b.action==='review'){
      const proof=unpack(b.proof);
      if(proof?.kind!=='device'||proof.id!==user.id||proof.model!==b.model)fail(403,'请重新识别该型号的设备');
      if(!Number.isInteger(b.score)||b.score<1||b.score>5||typeof b.text!=='string'||!b.text.trim()||b.text.length>800)fail(400,'请选择 1–5 星，并填写 1–800 字评价');
    }
    const path=root+'models/'+hash(b.model)+'.json';
    for(let attempt=0;attempt<4;attempt++){
      const old=await read(path);
      const rows=(old?.value.rows||[]).filter(r=>r.user!==user.id);
      if(b.action==='review')rows.push({user:user.id,name:user.name,score:b.score,text:b.text.trim(),date:Date.now()});
      try{await write(path,{model:b.model,rows},old);boardCache=null;return res.json({ok:true});}
      catch(e){if(!conflicted(e))throw e;}
    }
    fail(409,'同时发表的人较多，请重试');
  }catch(e){res.status(e.forumStatus||503).json({error:e.forumStatus?e.message:'社区服务暂时不可用，请稍后重试'});}
}
