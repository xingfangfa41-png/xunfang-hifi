import { describeDevice, pickUsb, usbHint, supportsUsbPicker } from './device-names.js';
import { Catalog, POPULAR_MODELS, normalize } from './catalog.js';
import { resolveDevice } from './device-match.js';

const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const button=(text,cls,click)=>{const b=el('button',cls,text);b.type='button';b.onclick=click;return b;};
const cardURL=name=>'#model/'+encodeURIComponent(name);
const featureNames=['Sennheiser HD 650','Moondrop Aria','Sony MDR-7506','Truthear Hexa','Audio-Technica ATH-M50x','Moondrop Chu',...POPULAR_MODELS];
const state={catalog:null,all:[],names:[],board:new Map(),boardReady:false,user:null,device:null,model:null,review:null,score:0,page:12,filter:'全部',route:0,chart:0,rows:[],register:false,view:'home'};
async function api(params,body){
  const response=await fetch('/api/forum?'+new URLSearchParams(params),body?
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),credentials:'same-origin'}:
    {credentials:'same-origin',cache:'no-store'});
  const result=await response.json().catch(()=>({error:'社区服务暂时不可用'}));
  if(!response.ok)throw Error(result.error||'请求失败，请重试');return result;
}
function note(text){$('notice').textContent=text;$('notice').hidden=!text;}
function typeInfo(model){
  const name=model.name.toLowerCase();
  const path=decodeURIComponent(model.sources[0].path).toLowerCase();
  if(/airpods( pro| \(|$)|buds|true wireless|tws|wf-1000|momentum true|linkbuds/.test(name))return ['真无线','tws'];
  if(path.includes('in-ear')||path.includes('earbud'))return ['入耳式','iem'];
  if(path.includes('over-ear')||path.includes('on-ear'))return ['头戴式',/hd (5|6|8)\d\d|dt (880|990|1990)|grado |sundara|edition xs|arya|focal clear/.test(name)?'open':'closed'];
  return ['耳机','closed'];
}
function brandName(model){
  const known=state.catalog.aliases.find(([,en])=>model.name.toLowerCase().startsWith(en.toLowerCase()+' '))?.[1];
  const brand=known||model.name.split(' ')[0];
  return {brand,title:model.name.slice(brand.length).trim()||model.name,local:model.title===model.name?brand:model.title.split(' ')[0]};
}
function dialog(id){if(!$(id).open)$(id).showModal();}
function showLogin(){state.register=false;authMode();$('auth-message').textContent='';$('logged').hidden=!state.user;$('account-form').hidden=!!state.user;$('account-name').textContent=state.user||'';dialog('auth');}
function authMode(){$('auth-title').textContent=state.register?'注册社区账号':'社区登录';$('auth-submit').textContent=state.register?'注册并登录':'登录';$('auth-switch').textContent=state.register?'使用已有账号':'注册社区账号';$('password').autocomplete=state.register?'new-password':'current-password';}
function updateUser(){$('user').textContent=state.user||'◉  登录';}
$('user').onclick=showLogin;$('auth-switch').onclick=()=>{state.register=!state.register;authMode();};
document.querySelectorAll('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$('account-form').onsubmit=async e=>{
  e.preventDefault();$('auth-submit').disabled=true;
  try{const data=await api({}, {action:state.register?'register':'login',name:$('nickname').value,password:$('password').value});
    state.user=data.name;$('password').value='';$('auth').close();updateUser();await route();}
  catch(error){$('auth-message').textContent=error.message;}finally{$('auth-submit').disabled=false;}
};
$('logout').onclick=async()=>{try{await api({}, {action:'logout'});state.user=null;state.device=null;$('password').value='';$('auth').close();updateUser();await route();}catch(error){note(error.message);}};
$('group').onclick=()=>dialog('group-info');
$('searchform').onsubmit=e=>{e.preventDefault();const hash='#search/'+encodeURIComponent($('search').value.trim());if(location.hash===hash)route();else location.hash=hash;};
const orderByRank=(a,b)=>b.score-a.score||b.count-a.count||a.model.localeCompare(b.model);
function directory(){
  if(!state.catalog||state.model)return;
  const ranking=state.view==='rank',searching=state.view==='search';
  const q=searching?state.query:'';
  let items;
  if(ranking)items=[...state.board.values()].filter(a=>a.count>0).sort(orderByRank).map(a=>state.catalog.groups.get(a.model.toLowerCase())).filter(Boolean);
  else if(q)items=state.catalog.search(q,Infinity).items;
  else items=state.all;
  if(state.filter!=='全部')items=items.filter(m=>typeInfo(m)[0]===state.filter);
  $('listing-title').textContent=ranking?'听友口碑榜':searching&&q?'搜索结果':'耳机型号库';
  $('count').textContent=ranking&&!state.boardReady?'评分待载入':items.length.toLocaleString('zh-CN')+' 个型号';
  $('filters').replaceChildren(...['全部','头戴式','入耳式','真无线'].map(label=>{
    const b=button(label,label===state.filter?'active':'',()=>{state.filter=label;state.page=12;directory();});
    b.setAttribute('aria-pressed',String(state.filter===label));return b;
  }));
  const cards=items.slice(0,state.page).map((m,index)=>{
    const [kind,art]=typeInfo(m),{title,local}=brandName(m);
    const a=el('a','card');a.href=cardURL(m.name);
    const fig=el('div','card-visual'),img=el('img');img.loading=index<3?'eager':'lazy';img.alt='';img.src='/assets/forum-'+art+'.webp';
    fig.append(img,el('small','','形态示意'));const body=el('div','card-body'),foot=el('div','card-foot');
    const stat=state.board.get(m.name);
    foot.append(el('span','score',stat?'★ '+stat.score.toFixed(1)+' · '+stat.count+' 人':state.boardReady?'☆ 待评分':'☆ 查看评价'),el('span','',kind));
    body.append(el('div','card-brand',local),el('h3','',title),foot);a.append(fig,body);return a;
  });
  if(!cards.length)cards.push(el('div','empty',ranking?(state.boardReady?'当前筛选下暂无已评分型号。使用者发表首条评价后，型号会列入口碑榜。':'暂时无法载入口碑榜，请稍后刷新。'):'没有找到符合条件的型号，可缩短关键词或切换分类。'));
  $('cards').replaceChildren(...cards);$('more').hidden=items.length<=state.page;

}
$('more').onclick=()=>{state.page+=24;directory();};
async function loadBoard(){
  try{const data=await api({action:'board'});state.board=new Map(data.models.map(s=>[s.model,s]));state.boardReady=true;}
  catch{state.boardReady=false;}
  if(!state.model)directory();
}
function renderPlot(){
  const container=$('plot'),rows=state.rows;if(!rows.length)return;
  const target=$('target').checked&&rows.some(row=>Number.isFinite(row[2]));
  const visible=rows.filter(r=>r[0]>=20&&r[0]<=20000);
  if(!visible.length){container.textContent='此来源缺少可绘制的数据';return;}
  const vals=visible.flatMap(r=>target?[r[1],r[2]]:[r[1]]).filter(Number.isFinite);
  const lo=Math.floor(Math.min(...vals)/5)*5,hi=Math.max(lo+10,Math.ceil(Math.max(...vals)/5)*5);
  const W=640,H=235,L=42,R=621,T=16,B=202;
  const x=f=>L+Math.log10(f/20)/3*(R-L),y=d=>B-(d-lo)/(hi-lo)*(B-T);
  const ns='http://www.w3.org/2000/svg';
  function svg(tag,attrs,txt){const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));if(txt!=null)n.textContent=txt;return n;}
  const canvas=svg('svg',{viewBox:'0 0 '+W+' '+H,role:'img','aria-label':'实测频响和目标曲线，横轴为对数频率，纵轴为相对电平'});
  for(const freq of [20,100,500,1000,5000,20000]){const px=x(freq);canvas.append(svg('line',{x1:px,y1:T,x2:px,y2:B,stroke:'#e1e6ee'}),svg('text',{x:px,y:B+19,'text-anchor':freq===20000?'end':'middle',fill:'#56667c','font-size':13},freq>=1000?freq/1000+'k':freq));}
  for(let db=lo;db<=hi;db+=(hi-lo>50?10:5)){canvas.append(svg('line',{x1:L,y1:y(db),x2:R,y2:y(db),stroke:db===0?'#b3c0d2':'#e1e6ee'}),svg('text',{x:L-7,y:y(db)+4,'text-anchor':'end',fill:'#56667c','font-size':12},db));}
  canvas.append(svg('text',{x:5,y:12,'font-size':12,fill:'#56667c'},'dB'),svg('text',{x:R,y:H,'text-anchor':'end','font-size':12,fill:'#56667c'},'Hz'));
  for(const col of target?[2,1]:[1]){let d='',start=true;for(const r of visible){if(!Number.isFinite(r[col])){start=true;continue;}d+=(start?'M':'L')+x(r[0]).toFixed(2)+' '+y(r[col]).toFixed(2);start=false;}
    canvas.append(svg('path',{d,fill:'none',stroke:col===1?'#215bce':'#c07128','stroke-width':col===1?2.8:2,'stroke-dasharray':col===1?'none':'6 4','stroke-linejoin':'round'}));}
  container.replaceChildren(canvas);
}
async function chart(){
  const m=state.model,ticket=++state.chart;if(!m)return;
  const entry=m.sources[Number($('sources').value)||0];state.rows=[];$('plot').textContent='正在读取实测数据…';$('target').disabled=true;
  $('chart-source').href=state.catalog.link(entry);
  try{const result=await state.catalog.profile(entry);if(ticket!==state.chart||m!==state.model)return;
    state.rows=result.measurements;const available=state.rows.some(r=>Number.isFinite(r[2]));$('target').disabled=!available;
    if(state.rows.length)renderPlot();else $('plot').replaceChildren(el('p','',result.availableAgain?'测量来源暂时无法访问。':'此来源暂缺曲线数据。'),button('重试','soft',chart));
  }catch{if(ticket===state.chart)$('plot').replaceChildren(button('重新载入频响','soft',chart));}
}
$('target').onchange=renderPlot;$('sources').onchange=chart;
function renderStars(){
  $('stars').replaceChildren(...[1,2,3,4,5].map(n=>{
    const b=button(n<=state.score?'★':'☆','star'+(n<=state.score?' on':''),()=>{state.score=n;renderStars();});
    b.setAttribute('aria-label',n+' 星');b.setAttribute('aria-pressed',String(state.score===n));return b;
  }));
}
function formState(){
  const matched=state.model&&state.device?.model===state.model.name;
  $('proof-state').textContent=matched?'已匹配此型号的设备名称。':state.device?'当前匹配的是 '+state.device.model+'。':'评分和评论仅向已匹配此型号的使用者开放。';
  $('verify').textContent=matched?'重新识别设备':'识别当前耳机';
  $('post-review').textContent=!state.user?'登录后评价':!matched?'连接耳机后评价':state.review?'更新我的评价':'发表评价';
}
function renderReviews(data){
  let rows=[...data.reviews];if($('review-sort').value==='high')rows.sort((a,b)=>b.score-a.score||b.date-a.date);
  $('reviews').replaceChildren(...rows.map(r=>{const line=el('article','review');line.append(el('b','',r.name),el('small','','设备名称匹配'),el('span','score','★ '+r.score+'/5'),el('p','',r.text),el('small','',new Date(r.date).toLocaleDateString('zh-CN')));return line;}));
  if(!rows.length)$('reviews').append(el('p','','还没有评价。用过这款耳机？分享你的听感。'));
  $('rating-value').textContent=data.count?data.score.toFixed(1):'—';$('rating-count').textContent=data.count+' 人评分 · 满分 5';
}
async function loadReviews(m){
  const request=state.route;$('reviews').textContent='正在载入评价…';
  try{const data=await api({model:m.name});if(state.route!==request)return;
    state.reviewData=data;state.review=data.reviews.find(r=>r.mine)||null;state.board.set(m.name,data.count?data:{...data,score:null});if(!data.count)state.board.delete(m.name);
    state.score=state.review?.score||0;$('review-text').value=state.review?.text||'';$('remove').hidden=!state.review;renderStars();renderReviews(data);formState();
  }catch{if(state.route===request)$('reviews').replaceChildren(el('p','','暂时无法载入评价。'),button('重新载入','soft',()=>loadReviews(m)));}
}
$('review-sort').onchange=()=>{if(state.reviewData)renderReviews(state.reviewData);};
function detail(m){
  const info=brandName(m),[kind,art]=typeInfo(m);
  document.title=m.name+' · 寻芳阁';$('profile-name').textContent=info.title;$('profile-brand').textContent=info.local+' / '+info.brand;
  $('profile-img').src='/assets/forum-'+art+'.webp';$('profile-meta').textContent=kind+' · '+m.sources.length+' 个测量来源';
  $('eq-link').href='/eq.html?model='+encodeURIComponent(m.name);
  $('rating-value').textContent='—';$('rating-count').textContent='载入中';
  $('sources').replaceChildren(...m.sources.map((s,i)=>new Option(s.source,String(i))));
  const preferred=m.sources.findIndex(s=>state.catalog.bundled[s.path]?.csv);if(preferred>=0)$('sources').selectedIndex=preferred;
  $('post-status').textContent='';$('review-text').value='';state.review=null;state.reviewData=null;state.score=0;$('remove').hidden=true;renderStars();formState();chart();loadReviews(m);
}
let tuneOnDetect=false;
function openTuner(model='', compact=false, settings=null){
  const url=new URL('/eq.html',location.origin);
  url.searchParams.set('inline','1');
  if(model) url.searchParams.set('model',model);
  else if(settings?.has('manual')) url.searchParams.set('manual','1');
  if(settings?.get('preset'))url.hash='eq='+settings.get('preset');
  const slot=$('editor-slot');
  if(slot.firstChild?.src!==url.href){
    const frame=document.createElement('iframe');
    frame.title='耳机参数均衡器';
    frame.onload=()=>{
      const body=frame.contentDocument?.body;
      if(!body)return;
      body.classList.toggle('tune-preview',frame.dataset.compact==='true');
      const resize=()=>{if(frame.isConnected)frame.style.height=Math.ceil(body.getBoundingClientRect().height+4)+'px';};
      if(window.ResizeObserver)new ResizeObserver(resize).observe(body);
      resize();
    };
    frame.src=url.href;
    slot.replaceChildren(frame);
  }
  const frame=slot.firstChild;
  frame.dataset.compact=String(compact);
  frame.contentDocument?.body?.classList.toggle('tune-preview',compact);
  $('close-tune').hidden=compact;
  $('inline-tune').hidden=false;
  
}
function closeTuner(){ $('inline-tune').hidden=true; $('editor-slot').replaceChildren(); }
$('close-tune').onclick=()=>{location.hash='home';};
$('detect-tune').onclick=()=>{ if(state.device)openTuner(state.device.model);else openDevices(true); };
function route(){
  if(!state.catalog)return;
  const raw=location.hash.slice(1);
  if(raw.startsWith('eq=')||new URLSearchParams(location.search).has('model')){location.replace('/eq.html'+location.search+location.hash);return;}
  const tuneLink=raw==='tune'||raw.startsWith('tune?');
  const tuneSettings=tuneLink?new URLSearchParams(raw.slice(5)):null;
  let [view,...parts]=(tuneLink?'tune':raw).split('/');let value;
  try{value=decodeURIComponent(parts.join('/'));}catch{value='';}
  state.route++;state.chart++;state.model=null;state.query='';state.filter='全部';state.page=12;note('');
  if(view==='model')state.model=state.catalog.groups.get(value.toLowerCase())||null;
  if(view==='model'&&!state.model){view='search';note('该型号暂未收录，可搜索其他型号。');}
  state.view=view||'home';state.query=view==='search'?value:'';
  $('directory').hidden=tuneLink||!!state.model;$('profile').hidden=!state.model;$('hero').hidden=tuneLink||!!state.model;
  $('search').value=state.query;
  document.querySelectorAll('[data-nav]').forEach(a=>a.classList.toggle('active',a.dataset.nav===(state.model||view==='search'||view==='models'?'home':state.view)));
  document.body.dataset.view=state.view;
  if(!state.model){
    const title=state.view==='rank'?'听友口碑榜':state.view==='models'||state.view==='search'?'耳机型号库':'耳机口碑广场';
    $('hero').querySelector('h1').replaceChildren(document.createTextNode(title),el('span','accent','.'));
    $('hero').querySelector('p').textContent=state.view==='rank'?'按使用者平均评分排序，同分优先展示评价人数更多的型号。':state.view==='models'||state.view==='search'?'按型号、品牌或佩戴方式查找耳机。':'查实测频响，听真实使用者怎么说。';
  }
  closeTuner();$('home-tune').hidden=!tuneLink;
  if(state.model)detail(state.model);else{document.title=tuneLink?'耳机调音 · 寻芳阁':'寻芳阁 · HiFi 社区';if(!tuneLink)directory();}
  window.scrollTo(0,0);
  if(tuneLink)openTuner(tuneSettings?.get('model')||'',!tuneLink,tuneSettings);
}
async function chooseDevice(kind,device){
  if (kind === 'bluetooth' && device.gatt && !device.gatt.connected) await device.gatt.connect();
  const info = await describeDevice(kind,device);
  const matches = info.candidates.map(label => ({label, model:resolveDevice(label,state.names)})).filter(x=>x.model);
  if(new Set(matches.map(x=>x.model)).size !== 1){
    $('device-message').textContent='设备显示为「'+info.display+'」，暂时无法唯一匹配耳机型号。';
    if(kind==='bluetooth' && state.device?.ref!==device) device.gatt?.disconnect();
    if(tuneOnDetect){$('devices').close();openTuner('',false,new URLSearchParams('manual=1'));note('已识别 '+info.display+'，暂无唯一匹配型号，已打开手动 EQ。');}
    return;
  }
  const {label,model}=matches[0];
  if(kind==='bluetooth'){
    if(!device.gatt?.connected)throw Error('设备未连接');
    device.addEventListener('gattserverdisconnected',()=>{if(state.device?.ref===device)clearDevice();},{once:true});
  }
  state.device={model,label,kind,ref:device};
  $('devices').close();
  if(tuneOnDetect){openTuner(model);return;}
  if(state.model?.name!==model)location.hash=cardURL(model);else formState();
}
function clearDevice(){state.device=null;if(state.model)formState();else directory();}
async function stillPresent(d){
  if(!d)return false;
  if(d.kind==='bluetooth')return !!d.ref.gatt?.connected;
  if(d.kind==='usb')return (await navigator.usb.getDevices()).includes(d.ref);
  return (await navigator.mediaDevices.enumerateDevices()).some(x=>x.kind==='audiooutput'&&x.deviceId===d.ref.deviceId&&x.label===d.ref.label);
}
navigator.usb?.addEventListener('disconnect',e=>{if(e.device===state.device?.ref)clearDevice();});
navigator.mediaDevices?.addEventListener('devicechange',async()=>{const d=state.device;if(d?.kind==='audio'&&!await stillPresent(d).catch(()=>false)&&state.device===d)clearDevice();});
function renderFallbackModels(){
  const list=$('fallback-models');
  const query=$('fallback-search').value.trim();
  if(!state.catalog){list.textContent='型号目录载入中';return;}
  const items=state.catalog.search(query,5).items.slice(0,5);
  list.replaceChildren(...items.map(item=>button(item.title,'fallback-model',()=>{
    $('devices').close();
    if(tuneOnDetect)openTuner(item.name);
    else location.hash=cardURL(item.name);
  })));
  if(!items.length)list.textContent='暂无匹配型号，可缩短关键词。';
}
$('fallback-search').oninput=renderFallbackModels;
function openDevices(forTuning=false){
  tuneOnDetect=forTuning===true;
  dialog('devices');const options=$('device-options');options.replaceChildren();$('device-message').textContent='';
  function action(label,fn){options.append(button(label,'soft',async()=>{
    try{await fn();}catch(e){$('device-message').textContent=e.name==='NotFoundError'?'已取消选择。':e.name==='NotAllowedError'?'设备权限未开启，可重试或在系统浏览器打开。':'未能读取设备，请检查连接。';}
  }));}
  $('usb-hint').textContent=usbHint();
  $('manual-device').open=!supportsUsbPicker();
  $('fallback-search').value='';
  renderFallbackModels();
  const usbButton=button('识别 Type-C / USB 设备','soft',async()=>{
    try{await chooseDevice('usb',await pickUsb());}catch(e){$('device-message').textContent=e.message;$('manual-device').open=true;}
  });
  usbButton.disabled=!supportsUsbPicker();
  options.append(usbButton);
  const media=navigator.mediaDevices;
  if(media?.selectAudioOutput)action('选择系统音频输出',async()=>chooseDevice('audio',await media.selectAudioOutput()));
  if(media?.enumerateDevices)action('查看已授权的音频输出',async()=>{
    const outputs=(await media.enumerateDevices()).filter(x=>x.kind==='audiooutput'&&x.label);
    options.querySelectorAll('[data-output]').forEach(e=>e.remove());
    if(!outputs.length){$('device-message').textContent='浏览器没有返回已命名的输出设备。可尝试 USB 或蓝牙识别。';return;}
    $('device-message').textContent='请选择正在使用的输出设备。';
    const labels=await Promise.all(outputs.map(out=>describeDevice('audio',out)));
    outputs.forEach((out,i)=>{const b=button(labels[i].display,'soft',()=>chooseDevice('audio',out));b.dataset.output='1';options.append(b);});
  });
  if(navigator.bluetooth?.requestDevice)action('选择蓝牙设备',async()=>chooseDevice('bluetooth',await navigator.bluetooth.requestDevice({acceptAllDevices:true,optionalServices:['device_information']})));
  if(!options.children.length)$('device-message').textContent='当前浏览器未提供设备选择接口。可在支持的系统浏览器中打开本页。';
}
$('verify').onclick=openDevices;
$('review-form').onsubmit=async e=>{
  e.preventDefault();if(!state.user){showLogin();return;}
  const model=state.model,d=state.device;
  if(!model||d?.model!==model.name){openDevices();return;}
  const text=$('review-text').value.trim();if(!state.score||!text){$('post-status').textContent='请选择星级并写下使用感受。';return;}
  const score=state.score;$('post-review').disabled=true;
  try{
    if(!await stillPresent(d)){clearDevice();throw Error('设备连接已变化，请重新识别。');}
    const {proof}=await api({}, {action:'connect',label:d.label,model:model.name});
    await api({}, {action:'review',model:model.name,score,text,proof});
    if(state.model===model){$('post-status').textContent='评价已发表。';await loadReviews(model);}
  }catch(error){if(state.model===model)$('post-status').textContent=error.message;}
  finally{$('post-review').disabled=false;}
};
$('remove').onclick=async()=>{const m=state.model;if(!m||!confirm('确定删除自己的这条评价？'))return;try{await api({}, {action:'delete',model:m.name});if(state.model===m)await loadReviews(m);}catch(error){$('post-status').textContent=error.message;}};
async function initialize(){
  try{
    const catalog=await Catalog.open();state.catalog=catalog;
    const featured=featureNames.map(n=>catalog.groups.get(n.toLowerCase())).filter(Boolean);
    state.all=[...new Set([...featured,...catalog.groups.values()])];state.names=state.all.map(m=>m.name);
    route();loadBoard();
    api({action:'session'}).then(data=>{state.user=data.name;updateUser();if(state.model)formState();}).catch(()=>{});
  }catch{note('型号目录载入失败，请刷新页面重试。');}
}
window.addEventListener('hashchange',route);initialize();
