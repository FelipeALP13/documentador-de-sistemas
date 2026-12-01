const ui = require('./crawler-interface');
const { waitForInterface } = require('./crawler-ui-state');

const normalize = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const opening = /^(?:nov[oa](?:\s|$)|criar (?:um |uma )?nov[oa](?:\s|$)|adicionar(?:\s|$)|cadastrar(?:\s|$)|incluir(?:\s|$)|novo cadastro(?:\s|$))/;
const dangerous = /\b(salvar|gravar|excluir|deletar|remover|enviar|submeter|confirmar|finalizar|publicar|pagar|aprovar|reprovar|bloquear|desativar|inativar)\b/;
const transientLoaderNavigation = url => /(?:^|\/)(?:loader|loading|preload|aguarde|processando)[^/?#]*\.(?:svg|gif|png|html?|jsp)(?:[?#]|$)/i.test(String(url || ''));

async function pageSignature(page) {
  const data = [];
  for (const frame of page.frames()) data.push(await frame.evaluate(() => {
    const root=document.querySelector('main,[role="main"],#content,#conteudo,.main-content,.content')||document.body;
    // Os mesmos contêineres que a descoberta de menus trata como navegação:
    // abrir um submenu (flyout) não pode parecer conteúdo novo.
    const excluded='nav,header,aside,footer,[role="navigation"],[role="menu"],[role="menubar"],.navbar,.sidebar,[id*="menu" i],[class*="menu" i],[id*="nav" i],[class~="nav" i],[class*="navbar" i],[class*="navigation" i],[class*="sidebar" i],script,style';
    const copy=root?.cloneNode(true);
    if(root===document.body)copy?.querySelectorAll(excluded).forEach(element=>element.remove());
    // Abas e etapas (steppers) costumam manter todos os painéis no DOM e só
    // alternar a visibilidade; o texto completo não muda. Considere também o
    // texto e os gráficos/tabelas efetivamente visíveis.
    const shown=element=>typeof element.checkVisibility==='function'?element.checkVisibility({visibilityProperty:true,opacityProperty:true}):!!element.getClientRects().length;
    // Dentro de um contêiner de conteúdo, ignore só a navegação que está nele.
    const outside=element=>{const nav=element.closest(excluded);return !nav||(root!==document.body&&!root.contains(nav))||nav===root};
    const visibleText=[];
    if(root){
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()&&visibleText.length<4000){
        const parent=walker.currentNode.parentElement,value=walker.currentNode.textContent.trim();
        if(value&&parent&&outside(parent)&&shown(parent))visibleText.push(value);
      }
    }
    const media=root?[...root.querySelectorAll('canvas,svg,table,img,iframe')].filter(element=>outside(element)&&shown(element)).slice(0,200).map(element=>{
      const rect=element.getBoundingClientRect();
      return [element.tagName,Math.round(rect.left),Math.round(rect.top),Math.round(rect.width),Math.round(rect.height)];
    }).filter(item=>item[3]*item[4]>=400):[];
    return {
    url: location.hash.length>1?location.href:location.href.split('#')[0], text: copy?.textContent || '', visibleText, media,
    fields: [...root.querySelectorAll('input,select,textarea,[role="dialog"]')].filter(el => el.getClientRects().length)
      .map(el => [el.tagName, el.getAttribute('type'), el.getAttribute('name')]),
    selected: [...root.querySelectorAll('[role="tab"][aria-selected="true"],.nav-tabs .active,.nav-pills .active,.tabs .active,.steps .active,.stepper .active,.wizard .active,.wizard-steps .active,[class*="step" i].active,[class*="step" i] .active,[class*="step" i] .current')]
      // Etapas só com ícone não têm texto: a posição identifica qual está ativa.
      .filter(el => el.getClientRects().length).map(el => [(el.innerText || el.textContent || '').trim(), Math.round(el.getBoundingClientRect().left)]),
  }}).catch(() => null));
  // Keep only a digest in memory; never persist field values or this DOM data.
  return require('node:crypto').createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

// Which page is on screen: frame addresses and visible headings outside the
// navigation. Closing a popup or a dropdown does not change it.
async function pageIdentity(page) {
  const data = [];
  for (const frame of page.frames()) data.push(await frame.evaluate(() => {
    const excluded='nav,header,aside,footer,[role="navigation"],[role="menu"],[role="menubar"],.navbar,.sidebar,[id*="menu" i],[class*="menu" i],[id*="nav" i],[class~="nav" i],[class*="navbar" i],[class*="navigation" i],[class*="sidebar" i]';
    const shown=element=>!!element.getClientRects().length&&getComputedStyle(element).visibility!=='hidden';
    const headings=[...document.querySelectorAll('h1,h2,[role="heading"]')].filter(element=>shown(element)&&!element.closest(excluded))
      .slice(0,5).map(element=>(element.innerText||element.textContent||'').replace(/s+/g,' ').trim());
    return [location.hash.length>1?location.href:location.href.split('#')[0],document.title,headings];
  }).catch(() => null));
  return JSON.stringify(data);
}

async function controls(page, kind) {
  const result = [];
  for (const frame of page.frames()) {
    const items = await frame.locator('button,a,input[type="button"],input[type="submit"],[role="button"],[role="tab"],[onclick],[aria-controls],[data-target],[data-bs-target]').evaluateAll(elements => {
      const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
      const activeDialog = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],.modal')].filter(visible)
        .sort((a, b) => (parseInt(getComputedStyle(a).zIndex) || 0) - (parseInt(getComputedStyle(b).zIndex) || 0)).at(-1);
      const selector = el => {
        if (el.id) {
          const candidate = '#' + CSS.escape(el.id);
          if (document.querySelectorAll(candidate).length === 1) return candidate;
        }
        const parts = [];
        for (let node = el; node?.nodeType === 1; node = node.parentElement) {
          const siblings = node.parentElement ? [...node.parentElement.children].filter(e => e.tagName === node.tagName) : [node];
          parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})`);
          if (node.tagName === 'BODY') break;
        }
        return parts.join(' > ');
      };
      return elements.filter(el => visible(el) && (!activeDialog || activeDialog.contains(el)) && !el.disabled && el.getAttribute('aria-disabled') !== 'true')
        .map(el => {
          const href=el.getAttribute('href')||'';
          const fallback=el.querySelector('[aria-label],[title]');
          const caption=(el.getAttribute('aria-label')||el.getAttribute('title')||fallback?.getAttribute('aria-label')||fallback?.getAttribute('title')||(el.tagName==='INPUT'?el.getAttribute('value'):el.innerText)||'').trim();
          const tabContainer=el.closest('[role="tablist"],.nav-tabs,.nav-pills,.tabs,.tabs-header,.tab-list,.tablist,.steps,.wizard-steps,.stepper,.step-navigation');
          const fragmentTarget=/^#[A-Za-z][\w:.-]*$/.test(href)&&document.querySelector(href);
          const pager=/^(?:proximo|próximo|anterior|next|previous|avançar|voltar)$/i.test(caption.replace(/\s+/g,' ').trim())
            ||!!el.closest('.pagination,.pager,[aria-label*="pagina" i],[aria-label*="pagination" i]');
          // Selects, comboboxes and dropdown buttons open a popup list over the
          // same screen; they are form fields, not tabs.
          const controlled=el.getAttribute('aria-controls')&&document.getElementById(el.getAttribute('aria-controls'));
          const popup=el.matches('[role="combobox"],[aria-haspopup]:not([aria-haspopup="false"])')||!!el.closest('[role="combobox"]')
            ||!!controlled?.matches?.('[role="listbox"],[role="menu"],[role="dialog"],[role="tree"],[role="grid"]');
          const tab=!pager&&!popup&&(el.matches('[role="tab"],[data-toggle="tab"],[data-bs-toggle="tab"],.nav-tabs a,.nav-pills a,[data-tab],[data-view],[data-panel]')||!!tabContainer||!!fragmentTarget||el.hasAttribute('aria-controls')||el.hasAttribute('data-target')||el.hasAttribute('data-bs-target'));
          return ({
          selector: selector(el),
          // Only static button captions; never read text/password input values.
          name: caption,
          submit: !!el.form && ['submit', 'image'].includes(el.type),
          navigation: !!el.closest('nav,aside,[role="navigation"],.sidebar'),
          primaryNavigation: !!el.closest('nav,aside,header,[role="navigation"],.sidebar,[id*="menu" i],[class*="menu" i]'),
          editor: !!el.closest('.tox,.mce-container,.cke,.ck-editor,[contenteditable="true"],[role="toolbar"]'),
          tab,
          selected: el.getAttribute('aria-selected') === 'true' || el.classList.contains('active') || el.parentElement?.classList.contains('active'),
          href,
          screen: !el.closest('nav,aside,header,[role="navigation"],form,table,[role="dialog"],[role="alertdialog"],.modal,.dropdown-menu,.pagination')
            && !tab
            && !!el.closest('main,[role="main"],#content,#conteudo,.content')
            && (el.getAttribute('role') === 'link' || (el.matches('a[href]') && !/^(#|javascript:|mailto:|tel:)/i.test(el.getAttribute('href'))
              && (() => { try { return new URL(el.href).origin === location.origin; } catch { return false; } })())),
        })});
    }).catch(() => []);
    const indices = [];
    for (let f = frame; f.parentFrame(); f = f.parentFrame()) indices.unshift(f.parentFrame().childFrames().indexOf(f));
    const counts = new Map();
    for (const item of items) {
      const name = normalize(item.name);
      if (!name || item.submit || item.editor || dangerous.test(name)) continue;
      if (kind === 'new' && (!opening.test(name) || item.navigation)) continue;
      if (kind === 'tab' && (!item.tab || item.primaryNavigation)) continue;
      if (kind === 'screen' && (!item.screen || opening.test(name))) continue;
      const occurrence = counts.get(name) || 0;
      counts.set(name, occurrence + 1);
      result.push({ ...item, name: item.name.replace(/\s+/g, ' '), framePath: indices, occurrence, kind });
    }
  }
  return result;
}

async function activate(page, descriptor) {
  const found = (await controls(page, descriptor.kind)).find(item => normalize(item.name) === normalize(descriptor.name)
    && item.occurrence === descriptor.occurrence && JSON.stringify(item.framePath) === JSON.stringify(descriptor.framePath));
  if (!found) throw new Error(`Controle de navegação não reencontrado: ${descriptor.name}`);
  const locator = ui.resolveFrame(page, found.framePath).locator(found.selector).first();
  await ui.activateMenuControl(locator);
}

async function openLinkedPage(page, descriptor) {
  const found = (await controls(page, descriptor.kind)).find(item => normalize(item.name) === normalize(descriptor.name)
    && item.occurrence === descriptor.occurrence && JSON.stringify(item.framePath) === JSON.stringify(descriptor.framePath));
  if (!found || !found.href || /^(#|javascript:|mailto:|tel:)/i.test(found.href)) return null;
  const frame = ui.resolveFrame(page, found.framePath);
  const url = new URL(found.href, frame.url()).href;
  const linked = await page.context().newPage();
  linked.setDefaultTimeout(5000);
  linked.on('dialog', dialog => dialog.dismiss().catch(() => {}));
  try {
    const response = await linked.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (response && response.status() >= 400) throw Object.assign(new Error(`O servidor retornou HTTP ${response.status()} ao abrir ${url}.`), { code: `HTTP_${response.status()}` });
    return linked;
  } catch (error) {
    await linked.close().catch(() => {});
    throw error;
  }
}

async function activateForm(page, descriptor) {
  const linked = await openLinkedPage(page, descriptor);
  if (linked) return linked;
  let navigation = null;
  let popup = null;
  const context = page.context();
  const onPage = candidate => { if (candidate !== page) popup = candidate; };
  const intercept = async route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.url().split('#')[0] !== page.url().split('#')[0]) {
      // Sistemas JSP antigos podem navegar um iframe para uma imagem/tela de
      // carregamento antes de apontá-lo para o formulário real. Deixe essa
      // etapa intermediária terminar e continue aguardando a próxima navegação.
      if (transientLoaderNavigation(request.url())) return route.fallback();
      navigation = { url: request.url(), method: request.method().toUpperCase() };
      // HTTP 204 cancela a navegação mantendo a tela atual. Um abort() deixaria
      // o frame em chrome-error://, e o Chrome recarregaria sozinho o formulário
      // na aba principal, contaminando a captura do próximo menu.
      return route.fulfill({ status: 204, body: '' });
    }
    return route.fallback();
  };
  context.on('page', onPage);
  await page.route('**/*', intercept);
  try {
    await activate(page, descriptor).catch(error => { if (!navigation) throw error; });
    for(let attempt=0;attempt<50&&!navigation&&!popup;attempt++)await page.waitForTimeout(100);
  } finally {
    await page.unroute('**/*', intercept);
    context.off('page', onPage);
  }
  if (page.url().startsWith('chrome-error://')) await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
  if (popup) { await popup.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {}); return popup; }
  if (!navigation) return page;
  if (navigation.method !== 'GET') throw Object.assign(new Error('A tela nova exige o reenvio de dados; a navegação foi bloqueada pelo modo somente leitura.'), { code: 'FORM_NAVIGATION_BLOCKED', recoverable: true });
  const isolated = await page.context().newPage();
  isolated.setDefaultTimeout(5000);
  isolated.on('dialog', dialog => dialog.dismiss().catch(() => {}));
  try {
    const response = await isolated.goto(navigation.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (response && response.status() >= 400) throw Object.assign(new Error(`O servidor retornou HTTP ${response.status()} ao abrir ${navigation.url}.`), { code: `HTTP_${response.status()}` });
    return isolated;
  } catch (error) {
    await isolated.close().catch(() => {});
    throw error;
  }
}

async function exploreContent(page, parts, { capture, report, restore, interfaceOptions = {}, onAction = () => {}, isKnownScreen = () => false, runReadAction = action => action() }) {
  const waitOn = target => waitForInterface(target, { ...interfaceOptions, failureCheck:target===page?interfaceOptions.failureCheck:undefined, allowForms: true });
  const wait = () => waitOn(page);
  const restoreRoute = async route => {
    await restore();
    const restored = [];
    for (const tab of route) { restored.push(tab.name); onAction(restored.join(' > ')); await runReadAction(async()=>{await activate(page, tab);await wait()}); }
  };
  // Read every visible tab, including JSP/Bootstrap tabs without role="tab".
  async function tabs(labels, route, ancestors = new Set(), depth = 0, allowNew = true, currentPage = page) {
    const items = await controls(currentPage, 'tab');
    const key = item => JSON.stringify([item.framePath, normalize(item.name), item.occurrence]);
    const siblings = new Set([...ancestors, ...items.map(key)]);
    for (const tab of items) {
      if (ancestors.has(key(tab))) continue;
      // The current page/form screenshot already represents the selected tab.
      if (tab.selected) continue;
      try {
        const before = await pageSignature(currentPage);
        onAction([...labels, tab.name].join(' > '));
        await runReadAction(async()=>{await activate(currentPage, tab);await waitOn(currentPage)});
        const deadline=Date.now()+5000;
        while((await pageSignature(currentPage))===before&&Date.now()<deadline)await currentPage.waitForTimeout(150);
        if((await pageSignature(currentPage))===before)throw Object.assign(new Error('O controle de aba não alterou o conteúdo da tela; nenhuma captura repetida foi gravada.'),{code:'TAB_NOT_OPENED',recoverable:true});
        await capture([...labels, tab.name], 'aba', currentPage);
        const nextRoute = [...route, tab];
        if (allowNew) await forms([...labels, tab.name], nextRoute);
        if (depth < 3) await tabs([...labels, tab.name], nextRoute, siblings, depth + 1, allowNew, currentPage);
        else if ((await controls(currentPage, 'tab')).some(item => !siblings.has(key(item)))) throw new Error('Há abas adicionais além do limite de profundidade; cobertura incompleta.');
      } catch (error) {
        await report([...labels, tab.name].join(' > '), error);
        if (allowNew) await restoreRoute(route);
      }
    }
  }
  async function forms(labels, route) {
    const openers = await controls(page, 'new');
    for (const opener of openers) {
      let formPage=page;
      try {
        const before = await pageSignature(page);
        onAction([...labels, opener.name].join(' > '));
        await runReadAction(async()=>{formPage=await activateForm(page,opener);await waitOn(formPage)});
        const deadline = Date.now() + 5000;
        while ((await pageSignature(formPage)) === before) {
          if (Date.now() >= deadline) throw Object.assign(new Error('O controle Novo não abriu outra tela; nenhuma alteração foi realizada.'), { code: 'FORM_NOT_OPENED', recoverable: true });
          await formPage.waitForTimeout(150);
          await waitOn(formPage);
        }
        await capture([...labels, opener.name], 'novo', formPage);
        await tabs([...labels, opener.name], [], new Set(), 0, false, formPage);
      } catch (error) { await report([...labels, opener.name].join(' > '), error); }
      // Reload the original list in the same session instead of submitting or
      // relying on Escape, which many JSP forms do not handle.
      finally {
        if(formPage!==page)await formPage.close().catch(()=>{});
        else await restoreRoute(route);
      }
    }
  }
  async function screens(labels, route, visited = new Set(), depth = 0) {
    const items = (await controls(page, 'screen')).filter(item=>!isKnownScreen(item.name));
    for (const screen of items) {
      const key = JSON.stringify([screen.framePath, normalize(screen.name), screen.href]);
      if (visited.has(key)) continue;
      visited.add(key);
      try {
        onAction([...labels, screen.name].join(' > '));
        await runReadAction(async()=>{await activate(page, screen);await wait()});
        await capture([...labels, screen.name], 'tela');
        const nextRoute = [...route, screen];
        await forms([...labels, screen.name], nextRoute);
        await tabs([...labels, screen.name], nextRoute);
        if (depth < 4) await screens([...labels, screen.name], nextRoute, visited, depth + 1);
        else if ((await controls(page, 'screen')).some(item => !visited.has(JSON.stringify([item.framePath, normalize(item.name), item.href])))) {
          throw Object.assign(new Error('Há telas internas além do limite seguro de profundidade.'), { code: 'SCREEN_DEPTH_LIMIT' });
        }
      } catch (error) { await report([...labels, screen.name].join(' > '), error); }
      finally { await restoreRoute(route); }
    }
  }
  await forms(parts, []);
  await tabs(parts, []);
  await screens(parts, []);
}

module.exports = { pageIdentity, exploreContent, controls, activate, pageSignature, transientLoaderNavigation };
