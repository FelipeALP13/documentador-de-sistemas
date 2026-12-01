const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {chromium}=require('playwright');
const ui=require('./crawler-interface');
const {waitForInterface}=require('./crawler-ui-state');
const {walkMenus}=require('./crawler-navigation');
const {exploreContent,pageSignature,pageIdentity}=require('./crawler-content');
const {attachNetworkMonitor}=require('./crawler-network');
const {takeUsableScreenshot}=require('./crawler-image');
const informationalDiagnosticCodes=new Set(['SCREEN_NOT_OPENED','FORM_NOT_OPENED','TAB_NOT_OPENED','SCREEN_DUPLICATE','EXTERNAL_LINK']);
function slug(s){return s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/gi,'_').replace(/^_|_$/g,'').slice(0,65)||'sem_nome'}
function browserLaunchOptions(options={}){
 const visible=options.headless===false;
 return {
  headless:!visible,
  channel:options.browserChannel||process.env.DOCUMENTADOR_BROWSER_CHANNEL||'chrome',
  args:['--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding',...(visible?['--start-maximized','--window-position=0,0']:[])],
 };
}
function browserContextOptions(options={}){
 return options.headless===false
  ? {viewport:null,serviceWorkers:'block'}
  : {viewport:{width:1280,height:900},deviceScaleFactor:1,serviceWorkers:'block'};
}
async function maximizePageWindow(page){
 const session=await page.context().newCDPSession(page);
 try{
  const {windowId}=await session.send('Browser.getWindowForTarget');
  await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'maximized'}});
 }finally{await session.detach()}
}
async function main(options={}){
 const env=options.credentials||require('dotenv').parse(fs.readFileSync(path.join(__dirname,'.env')));
 const root=options.artifactsRoot||path.join(__dirname,'artifacts');
 const run=new Date().toISOString().replace(/[:.]/g,'-');
 const out=path.join(root,run);
 const records=[];const errors=[];const hashes=new Map();
 const warnings=[];const notices=[];
 let status='running',traversal=null;
 const log=options.log||console.log;
 const secrets=[env.SISTEMA_USER,env.SISTEMA_PASS];
 const redact=ui.redactor(secrets);
 function flush(menu){if(requestLog)fs.writeFileSync(path.join(out,'requisicoes.json'),JSON.stringify(requestLog,null,1));fs.writeFileSync(path.join(out,'scan-manifest.json'),JSON.stringify({run,startedAt:run,finishedAt:status==='running'?null:new Date().toISOString(),status,traversal,menu:menu.map(m=>({name:m.name,parentNames:m.parentNames||[],framePath:m.framePath})),records,errors,warnings,notices},(key,value)=>['image','duplicateOf','diagnostic','sha256','run','startedAt','finishedAt'].includes(key)?value:typeof value==='string'?redact(value):value,2))}
 fs.mkdirSync(out,{recursive:true});
 let browser,context,page,network,readOnly=false,authNavigation=null,allowAuthReplay=false,authenticatedUrl='',readActionDepth=0,externalNavigation='',currentAction='login';
 // Diagnóstico opcional: método, endereço sem parâmetros e só os NOMES dos
 // campos enviados (nunca valores), para auditar o que a varredura dispara.
 const requestLog=options.requestLog?[]:null;
 const fieldNames=body=>{if(!body)return [];try{return [...new URLSearchParams(body).keys()].slice(0,30)}catch{return []}};
 const logRequest=(request,decision)=>{
  if(!requestLog||['image','font','stylesheet','media'].includes(request.resourceType()))return;
  let address='';try{const url=new URL(request.url());address=url.origin+url.pathname}catch{address='[inválido]'}
  requestLog.push({at:new Date().toISOString(),action:redact(currentAction),method:request.method(),type:request.resourceType(),navigation:request.isNavigationRequest(),url:redact(address),fields:fieldNames(request.postData()).map(redact),decision,readAction:readActionDepth>0});
 };
 let menu=[];
 const withReadAction=async action=>{
  readActionDepth++;
  try{return await action()}finally{readActionDepth--}
 };
 const launchBrowser=()=>chromium.launch(browserLaunchOptions(options));
 const discoverMenusSettled=async()=>{
  const deadline=Date.now()+(options.menuSettleTimeoutMs||3000);
  let previous='',stableSince=0,latest=[];
  do{
   latest=await ui.discoverMenus(page);
   const signature=JSON.stringify(latest.map(item=>[item.framePath,item.parentNames,item.name,item.href,item.visible]));
   if(signature!==previous){previous=signature;stableSince=Date.now()}
   else if(Date.now()-stableSince>=650)return latest;
   await page.waitForTimeout(150);
  }while(Date.now()<deadline);
  return latest;
 };
 const pageShowsLabel=async label=>{
  const expected=String(label||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toLowerCase();
  for(const frame of page.frames()){
   const found=await frame.locator('h1:visible,h2:visible,[aria-current="page"]:visible,.breadcrumb .active:visible').evaluateAll((elements,value)=>elements.some(element=>(element.innerText||element.textContent||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toLowerCase()===value),expected).catch(()=>false);
   if(found)return true;
  }
  return false;
 };
 const interfaceOptions={timeout:options.interfaceTimeoutMs||30000,allowBlocked:true,failureCheck:()=>network?.failure({documentOnly:true}),stalledFailureCheck:target=>target===page?network?.failure():null,stalledMs:options.stalledLoaderMs||10000,onNotice:message=>{notices.push({message});log(message)}};
 const hostOf=url=>{try{return new URL(url).host}catch{return 'endereço externo'}};
 const systemOrigin=url=>{try{const origin=new URL(url).origin;return [env.SISTEMA_URL,authenticatedUrl].some(base=>{try{return new URL(base).origin===origin}catch{return false}})||/^(?:about|data|blob|chrome-error):/i.test(url)}catch{return true}};
 const isMainFrame=request=>{try{return !request.frame().parentFrame()}catch{return false}};
 const handleRequest=route=>{
  const settle=promise=>promise.catch(error=>{if(!/Route is already handled/i.test(error.message))throw error});
  const request=route.request(),method=request.method().toUpperCase();
  if(!readOnly&&request.isNavigationRequest()&&method==='POST')authNavigation={method,url:request.url()};
  const description=`${request.url()} ${request.postData()||''}`;
  const destructiveNavigation=/(?:^|[\/_?&=.-])(delete|remove|destroy|save|update|submit|approve|reject|publish|payment|pay|cancel|confirm|finalize|logout|signout|excluir|remover|salvar|gravar|atualizar|enviar|submeter|aprovar|reprovar|publicar|pagar|cancelar|confirmar|finalizar|encerrar|sair)(?:$|[\/_?&=.-])/i.test(description);
  const authReplay=allowAuthReplay&&authNavigation&&method===authNavigation.method&&request.url()===authNavigation.url;
  const mutationMethod=!['GET','HEAD','OPTIONS'].includes(method);
  // Several JSP systems load a consultation screen through POST/XHR. Permit a
  // neutral POST only while the crawler is activating a control that it has
  // already classified as safe. Background writes remain blocked, as do all
  // requests whose URL or payload describes a destructive action.
  const scopedReadPost=readActionDepth>0&&method==='POST'&&!destructiveNavigation;
  const blocked=['PUT','PATCH','DELETE'].includes(method)||(readOnly&&!authReplay&&((mutationMethod&&!scopedReadPost)||destructiveNavigation));
  if(blocked){logRequest(request,'bloqueada');notices.push({message:'Uma tentativa de alteração foi bloqueada pelo modo somente leitura.'});return settle(route.abort('aborted'))}
  // Um item de menu pode abrir outro site (WhatsApp, ajuda, redes sociais).
  // Ele não faz parte do sistema documentado: a navegação é cancelada sem
  // trocar de página e o item é registrado como link externo.
  if(readOnly&&request.isNavigationRequest()&&!authReplay&&isMainFrame(request)&&!systemOrigin(request.url())){
   externalNavigation=hostOf(request.url());logRequest(request,'externa-cancelada');
   return settle(route.fulfill({status:204,body:''}));
  }
  logRequest(request,mutationMethod?(scopedReadPost?'liberada-post-leitura':'liberada-autenticacao'):'liberada');
  return settle(route.continue());
 };
 const createContextPage=async()=>{
  context=await browser.newContext(browserContextOptions(options));
  await context.route('**/*',handleRequest);
  page=await context.newPage();page.setDefaultTimeout(5000);
  if(options.headless===false)await maximizePageWindow(page);
  page.on('dialog',dialog=>dialog.dismiss().catch(()=>{}));
 };
 async function report(label,e){
  const file=await ui.writeDiagnostic(page,out,e,secrets,env.SISTEMA_URL);
  const recoverable=!!e.recoverable||/^HTTP_(?:\d+|5XX)$/.test(e.code||'')||e.code==='NETWORK_FAILURE';
  const item={label:redact(label),error:redact(e.message.split('\n')[0]).replace(/https?:\/\/[^\s"']+/g,u=>ui.safeUrl(u,redact)),diagnostic:path.basename(file),code:e.code||null};
  const informational=informationalDiagnosticCodes.has(item.code);
  if(informational)notices.push({message:`${item.label}: ${item.error}`,...item});
  else (recoverable?warnings:errors).push(item);
  flush(menu);log(`${informational?'Observação':recoverable?'Aviso':'Falha'} em ${item.label}: ${item.error}`);log('Diagnóstico:',file);
  return {recoverable:recoverable||informational};
 }
 try{
  browser=await launchBrowser();
  await createContextPage();
  await page.goto(env.SISTEMA_URL,{waitUntil:'domcontentloaded',timeout:45000});
  menu=await ui.login(page,env,options.loginTimeoutMs||30000);
  authenticatedUrl=page.url().split('#')[0];
  readOnly=true;
  const recordScriptNotice=message=>{
   const notice={message:redact(message),label:'interface',code:'PAGE_SCRIPT_ERROR'};
   notices.push(notice);log(`Observação: ${notice.message}`);
  };
  network=attachNetworkMonitor(page,url=>ui.safeUrl(url,redact),recordScriptNotice);
  const resumeCurrent=async()=>{
   if(await ui.findLogin(page,{strict:true})){
    const message='A sessão expirou; autenticando novamente para continuar.';
    notices.push({message});log(message);readOnly=false;
    try{menu=await ui.login(page,env,options.loginTimeoutMs||30000);authenticatedUrl=page.url().split('#')[0]}finally{readOnly=true}
    network.reset('recuperação da sessão');
   }
   const discovered=await ui.discoverMenus(page);
   const available=discovered.some(item=>!item.virtual)||discovered.some(item=>item.virtual)&&page.url().split('#')[0]===authenticatedUrl;
   if(!available)return false;
   await waitForInterface(page,interfaceOptions);
   return true;
  };
  const recover=async()=>{
   network?.reset('recuperação');
   if(await resumeCurrent().catch(()=>false)){log('Continuando pela interface autenticada atual.');return}
   log('Retornando pelo histórico para continuar a varredura.');
   for(let attempt=0;attempt<4;attempt++){
    allowAuthReplay=true;
    const response=await page.goBack({waitUntil:'domcontentloaded',timeout:15000}).catch(()=>null).finally(()=>{allowAuthReplay=false});
    network?.reset('recuperação pelo histórico');
    if(await resumeCurrent().catch(()=>false))return;
    if(!response)break;
   }
   log('Recuperando pela URL de acesso para continuar a varredura.');
   let response=await page.goto(env.SISTEMA_URL,{waitUntil:'domcontentloaded',timeout:30000});
   network?.reset('recuperação pela URL de acesso');
   // Some SPAs serve their login shell with HTTP 404; judge by what the page shows.
   if(await resumeCurrent().catch(()=>false))return;
   log('Reiniciando a sessão temporária para recuperar a interface.');
   network?.dispose();network=null;
   await browser.close();
   browser=await launchBrowser();
   authNavigation=null;allowAuthReplay=false;
   await createContextPage();
   readOnly=false;
   try{
    response=await page.goto(env.SISTEMA_URL,{waitUntil:'domcontentloaded',timeout:30000});
    try{menu=await ui.login(page,env,options.loginTimeoutMs||30000)}
    catch(error){
     if(response&&response.status()>=400)throw Object.assign(new Error(`O servidor retornou HTTP ${response.status()} ao abrir ${ui.safeUrl(response.url(),redact)}.`),{code:`HTTP_${response.status()}`});
     throw error;
    }
    authenticatedUrl=page.url().split('#')[0];
   }finally{readOnly=true}
   network=attachNetworkMonitor(page,url=>ui.safeUrl(url,redact),recordScriptNotice);
   network.reset('recuperação por nova sessão');
   if(!(await resumeCurrent()))throw new Error('A interface autenticada não ficou disponível durante a recuperação.');
  };
  flush(menu);log('Menus encontrados:',menu.length);
  async function capture(parts,kind,targetPage=page){
   const label=parts.join(' > ');
   await waitForInterface(targetPage,{...interfaceOptions,failureCheck:targetPage===page?interfaceOptions.failureCheck:undefined,allowForms:true});
   const {bytes,recoveredLoading}=await takeUsableScreenshot(targetPage,{timeout:options.captureTimeoutMs||30000,staleLoaderMs:options.staleLoaderMs||4000});
   if(recoveredLoading){const message=redact(`Camada de carregamento obsoleta removida temporariamente em ${label}.`);notices.push({message});log(message)}
   const sha=crypto.createHash('sha256').update(bytes).digest('hex');
   const duplicate=hashes.get(sha);
   if(duplicate){const error=new Error(`A tela ficou visualmente idêntica a ${duplicate}; nenhuma captura repetida foi gravada.`);error.code='SCREEN_DUPLICATE';error.recoverable=true;throw error}
   const rel=path.join(...parts.slice(0,2).map(p=>slug(redact(p))),`${kind}${parts.length>2?'_'+slug(redact(parts.slice(2).join('_'))):''}_${records.length+1}.jpg`);
   const dest=path.join(out,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes);hashes.set(sha,rel)
   const metadata=[];
   for(const frame of targetPage.frames()){
    if(frame.isDetached())continue;
    metadata.push(await frame.evaluate(()=>({text:(document.querySelector('main')||document.body)?.innerText||'',heading:[...document.querySelectorAll('h1,h2')].map(e=>e.textContent),tabs:[...document.querySelectorAll('[role="tab"]')].map(e=>e.textContent),buttons:[...document.querySelectorAll('button,input[type="submit"]')].map(e=>e.textContent||e.getAttribute('aria-label')||'')})).catch(()=>({text:'',heading:[],tabs:[],buttons:[]})));
   }
   records.push({label,kind,image:rel,duplicateOf:null,heading:metadata.flatMap(m=>m.heading).slice(0,10),tabs:metadata.flatMap(m=>m.tabs),buttons:metadata.flatMap(m=>m.buttons).map(s=>s.trim()).filter(Boolean).slice(0,30),text:redact(metadata.map(m=>m.text).join('\n').slice(0,20000)),sha256:sha});
   flush(menu);log(redact(`[${records.length}] ${label}`));
  }
  const menuFilter=options.menuFilter||null;
  const queue=menuFilter?menu.filter(item=>menuFilter([...item.parentNames||[],item.name].join(' > '))):menu;
  if(menuFilter)log('Menus selecionados para o diagnóstico:',queue.length);
  traversal=await walkMenus(page,queue,{
   maxMenus:options.maxMenus||1000,
   discoverAfterOpen:menuFilter?async()=>[]:discoverMenusSettled,
   open:async entry=>withReadAction(async()=>{
    const label=[...entry.parentNames||[],entry.name].join(' > '),before=await pageSignature(page),beforeIdentity=await pageIdentity(page),alreadyVisible=await pageShowsLabel(entry.name);
    const frame=ui.resolveFrame(page,entry.framePath);
    const href=String(entry.href||'').trim();
    const alreadyAtTarget=!!frame&&href&&!/^(?:#|javascript:|mailto:|tel:)/i.test(href)&&new URL(href,frame.url()).href.split('#')[0]===frame.url().split('#')[0];
    network.reset(label);externalNavigation='';currentAction=`menu: ${label}`;
    const external=()=>externalNavigation&&Object.assign(new Error(`O item abre um site externo (${externalNavigation}); ele não faz parte do sistema e não foi capturado.`),{code:'EXTERNAL_LINK',recoverable:true});
    try{await ui.openMenu(page,entry,interfaceOptions)}catch(error){throw external()||error}
    if(external())throw external();
    if(await ui.findLogin(page,{strict:true}))throw Object.assign(new Error('A sessão retornou à tela de login.'),{code:'SESSION_EXPIRED'});
    const navigated=async()=>(await pageIdentity(page))!==beforeIdentity;
    if(alreadyVisible||alreadyAtTarget)return {changed:true,navigated:await navigated()};
    // Algumas telas JSP só trocam o conteúdo depois que a interface já parece
    // pronta (requisição disparada por timer). Aguarde um pouco antes de
    // concluir que o item não abriu nada.
    const lateDeadline=Date.now()+(options.lateScreenMs??4000);
    for(;;){
     if((await pageSignature(page))!==before){await waitForInterface(page,interfaceOptions);return {changed:true,navigated:await navigated()}}
     if(Date.now()>=lateDeadline)return {changed:false};
     await new Promise(resolve=>setTimeout(resolve,250));
    }
   }),
   recover,report,onQueue:()=>flush(menu),onWarning:message=>{warnings.push(message);log(message)},
   onRetry:entry=>{const message=redact(`Nova tentativa de navegação: ${[...entry.parentNames||[],entry.name].join(' > ')}`);notices.push({message});log(message)},
   visit:async entry=>{
    const parts=entry.parentNames?.length?[...entry.parentNames,entry.name]:[entry.name];
    await capture(parts,'geral');
   await exploreContent(page,parts,{capture,report,interfaceOptions,runReadAction:withReadAction,onAction:label=>{network.reset(label);currentAction=`conteúdo: ${label}`},isKnownScreen:name=>menu.some(item=>item.name===name),restore:async()=>{
     const findCurrent=async()=>(await ui.discoverMenus(page)).find(item=>item.name===entry.name&&JSON.stringify(item.parentNames)===JSON.stringify(entry.parentNames)&&JSON.stringify(item.framePath)===JSON.stringify(entry.framePath)&&(!entry.virtual||page.url().split('#')[0]===authenticatedUrl));
     network.reset(`retorno para ${parts.join(' > ')}`);
     let current=await findCurrent();
     if(current||!entry.virtual){try{await withReadAction(()=>ui.openMenu(page,current||entry,interfaceOptions));return}catch{}}
     await recover();
     current=await findCurrent();
     if(!current&&entry.virtual)throw Object.assign(new Error('Não foi possível retornar à tela após abrir o formulário.'),{code:'RESTORE_FAILED',recoverable:true});
     try{await withReadAction(()=>ui.openMenu(page,current||entry,interfaceOptions))}catch{throw Object.assign(new Error('Não foi possível retornar à tela após abrir o formulário.'),{code:'RESTORE_FAILED',recoverable:true})}
    }});
   }
  });
  if(!traversal.visited)throw new Error('Nenhum menu pôde ser capturado. Consulte os diagnósticos da execução.');
  status=traversal.complete&&!errors.length?'complete':'partial';
 }catch(e){status='failed';await report('execução',e);throw new Error(`${errors.at(-1).error} Diagnóstico em: ${out}`);}
 finally{flush(menu);await browser?.close();log(status==='complete'?'Concluído:':status==='partial'?'Varredura parcial:':'Falha:',out,'capturas:',new Set(records.map(r=>r.image)).size,'erros:',errors.length,'avisos:',warnings.length,'observações:',notices.length)}
 return {out,run,status,complete:status==='complete',records:records.length,errors:errors.length,pending:traversal?.pending.length||0,warnings,notices};
}
if(require.main===module)main().catch(e=>{console.error('Falha:',e.message);process.exitCode=1});
module.exports={main,slug,browserLaunchOptions,browserContextOptions,maximizePageWindow};
