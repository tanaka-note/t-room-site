import {categoryCatalog,categoryDeleteReason,DEPRECIATION_ACCOUNT_ID,isAccountListArchived} from './household-domain.mjs';

(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const currency = new Intl.NumberFormat('ja-JP', {style:'currency',currency:'JPY',maximumFractionDigits:0});
  const money = n => currency.format(n);
  const today = () => new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  function balanceDifference(current, comparison) {
    if (comparison === null) return 'ー';
    const difference = current - comparison;
    return (difference > 0 ? '+' : '') + money(difference);
  }
  function previousMonth(month) {
    const date = new Date(`${month}-01T00:00:00Z`);
    date.setUTCDate(0);
    return date.toISOString().slice(0,7);
  }
  const nav = TroomDialogNavigation.create({key:'troomHouseholdDialogs'});
  let data={accounts:[],transactions:[],categories:[],snapshots:[],historical:[]}, revision=0, session=null, busy=false, activity=Date.now(), confirmation=null, restoreFile=null;
  let classification=categoryCatalog(data), categoryParentOpen=null, categoryEditContext=null, categoryOrderScope=null;
  const editors=new Map(), channel=typeof BroadcastChannel==='function'?new BroadcastChannel('household-ledger'):null;
  let sessionGeneration=0,expiryTimer=null,cleanupPlan=null,visibleEntries=200,entryCriteria='',entryType='expense';
  const pendingRequests=new Set(),downloadUrls=new Set();
  let encryptedLedger=null;
  let keyShareFrame=null,keyShareTimer=null,keyShareForced=false;
  function cancelKeySharing(){if(keyShareFrame!==null)cancelAnimationFrame(keyShareFrame);if(keyShareTimer!==null)clearTimeout(keyShareTimer);keyShareFrame=keyShareTimer=null;keyShareForced=false;}
  function scheduleKeySharing(force,generation){
    if(!encryptedLedger||session?.role!=='owner')return;
    keyShareForced ||= force;
    if(keyShareFrame!==null||keyShareTimer!==null)return;
    // Yield one paint before optional sharing work. Live session/recipient
    // checks still run, and stale callbacks cannot use a replacement ledger.
    const ledger=encryptedLedger;
    keyShareFrame=requestAnimationFrame(()=>{
      keyShareFrame=null;
      keyShareTimer=setTimeout(async()=>{
        keyShareTimer=null;const forced=keyShareForced;keyShareForced=false;
        try{currentGeneration(generation);await ledger.refreshSharedKeys({force:forced});currentGeneration(generation);}
        catch(error){if(!error.discarded)report(error,'message',generation);}
      },0);
    });
  }
  const discarded=()=>Object.assign(new Error('ログイン状態が変わりました。'),{discarded:true});
  function currentGeneration(generation){if(generation!==sessionGeneration)throw discarded();}
  function report(error,id='message',generation=sessionGeneration){if(!error.discarded&&generation===sessionGeneration)$(id).textContent=error.message;}
  let assetPoints=[], assetChart=null, chartPeriod='all';
  let deferredInstallPrompt=null, installPromptOpen=false, installed=false;
  const appDisplay=window.matchMedia('(display-mode: standalone)');
  const isInstalled=()=>installed||appDisplay.matches||navigator.standalone===true;
  function installHelp(message){$('install-help').textContent=message;$('install-help').hidden=false;}
  function updateInstallState(){
    $('install-app').hidden=isInstalled();$('install-app').disabled=busy||installPromptOpen;
    if(isInstalled())installHelp('家計簿をウェブアプリとして利用しています。');
  }
  function manualInstallHelp(){
    const ua=navigator.userAgent,isIOS=/iPhone|iPad|iPod/i.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    if(isIOS)return 'Safariの共有メニューから「ホーム画面に追加」を選び、「追加」を押してください。「Webアプリとして開く」がある場合はオンにします。Safari以外で開いている場合は、Safariでこのページを開いてください。';
    if(/Android/i.test(ua))return 'Chromeなど対応ブラウザのメニューから「ホーム画面に追加」または「アプリをインストール」を選んでください。';
    return 'Chrome・Edgeなどのアドレスバーのインストールボタン、またはブラウザのメニューから「アプリをインストール」を選んでください。MacのSafariでは「ファイル」→「Dockに追加」を選べます。';
  }
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferredInstallPrompt=event;if(!isInstalled())updateInstallState();});
  window.addEventListener('appinstalled',()=>{installed=true;deferredInstallPrompt=null;updateInstallState();});
  appDisplay.addEventListener('change',updateInstallState);
  window.addEventListener('pageshow',updateInstallState);
  $('install-app').onclick=async()=>{
    if(busy||installPromptOpen||isInstalled())return;
    if(!deferredInstallPrompt){installHelp(manualInstallHelp());return;}
    const prompt=deferredInstallPrompt;deferredInstallPrompt=null;installPromptOpen=true;markDirty();updateInstallState();
    try{await prompt.prompt();const choice=await prompt.userChoice;if(!isInstalled())installHelp(choice?.outcome==='accepted'?'追加操作を受け付けました。完了後はホーム画面やアプリ一覧から開けます。':manualInstallHelp());}
    catch{if(!isInstalled())installHelp(`追加画面を開けませんでした。${manualInstallHelp()}`);}
    finally{installPromptOpen=false;markDirty();updateInstallState();document.dispatchEvent(new Event('troom:auto-update-ready'));}
  };
  updateInstallState();
  TRoomDatePicker.setNavigation(nav);
  TRoomDateWheel.initialize(nav,()=>busy);
  for(const event of ['click','keydown'])$('period').addEventListener(event,()=>{if($('date-wheel-dialog').open)$('date-wheel-title').textContent='表示月を選択';});
  const moneyNumber=input=>Number(String(input.value).normalize('NFKC').replaceAll(',',''));
  function formatMoney(input){
    const before=input.value,caret=input.selectionStart,plain=before.normalize('NFKC').replaceAll(',','');
    const valid=/^-?\d*$/.test(plain),n=Number(plain),signed=input.dataset.money==='signed';
    input.setCustomValidity(valid&&plain!==''&&plain!=='-'&&Number.isSafeInteger(n)&&Math.abs(n)<=90000000000&&(signed||n>0)?'':'範囲内の整数円で入力してください。');
    if(!valid)return;
    input.value=plain.replace(/\B(?=(\d{3})+(?!\d))/g,',');
    if(caret!==null&&document.activeElement===input){const count=before.slice(0,caret).replaceAll(',','').length;let seen=0,pos=0;while(pos<input.value.length&&seen<count){if(input.value[pos]!==',')seen++;pos++;}input.setSelectionRange(pos,pos);}
  }
  document.addEventListener('input',event=>{if(event.target.matches('[data-money]')&&!event.isComposing)formatMoney(event.target);},true);
  const categoryFor=t=>classification.resolve(t.categoryId);
  const totals=a=>a.items.reduce((sum,i)=>sum+i.amount,0);
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  function button(label,action,cls=''){const b=el('button',label,cls);b.type='button';b.onclick=action;return b;}
  function options(select,rows,placeholder){const old=select.value;select.replaceChildren();if(placeholder!==undefined){const o=new Option(placeholder,'');select.add(o);}for(const [value,label]of rows)select.add(new Option(label,value));if([...select.options].some(o=>o.value===old))select.value=old;}
  function field(form,name){return form.elements.namedItem(name);}
  function markDirty(){for(const [id,e]of editors){e.form.dataset.troomDirty=String($(id).open&&e.initial!==e.serialize());}document.body.dataset.troomUpdateBlock=String(busy||installPromptOpen||[...editors].some(([id,e])=>$(id).open&&e.initial!==e.serialize()));}
  function setBusy(value){busy=value;document.body.dataset.troomUpdateBlock=String(value);for(const b of document.querySelectorAll('button'))b.disabled=value;for(const form of document.querySelectorAll('dialog form'))form.inert=value;$('restore').disabled=value||!restoreFile;assetChart?.setBusy(value);updateItemControls();updateCategoryDelete();updateCategoryOrderControls();markDirty();updateInstallState();}
  function resetSession(broadcast=false){
    sessionGeneration++;cancelKeySharing();encryptedLedger?.clear();encryptedLedger=null;clearTimeout(expiryTimer);expiryTimer=null;
    for(const controller of pendingRequests)controller.abort();pendingRequests.clear();
    for(const url of downloadUrls)URL.revokeObjectURL(url);downloadUrls.clear();
    session=null;revision=0;visibleEntries=200;entryCriteria='';entryType='expense';data={accounts:[],transactions:[],categories:[],snapshots:[],historical:[]};assetPoints=[];chartPeriod='all';
    confirmation=restoreFile=editingAccount=cleanupPlan=null;categoryParentOpen=categoryEditContext=categoryOrderScope=null;
    $('category-manage-list').replaceChildren();$('category-order-list').replaceChildren();$('category-edit-notice').textContent='';
    $('category-order-title').textContent='並び替え';
    $('entry-parent').replaceChildren();
    document.querySelector('#entry-form [name=categoryId]').replaceChildren();
    document.querySelector('#category-edit-form [name=parentId]').replaceChildren();
    $('maintenance-summary').textContent='';$('maintenance-apply').hidden=true;
    nav.reset();for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
    clearCategoryDetail();
    for(const form of document.querySelectorAll('#app-view form,dialog form'))form.reset();
    for(const input of document.querySelectorAll('#app-view input:not([type=checkbox]),#app-view textarea,dialog input:not([type=checkbox]),dialog textarea')){input.value='';input.setCustomValidity('');}
    for(const e of editors.values()){e.initial='';e.id=e.requestId=null;e.expectedRevision=0;e.form.dataset.troomDirty='false';}
    $('account-items').replaceChildren();$('balance-history').replaceChildren();$('search').value='';$('period').value=today().slice(0,7);$('period-mode').value='month';
    $('restore-file').value='';$('restore-preview').textContent='';
    for(const id of ['confirm-title','confirm-copy','confirm-error','entry-error','account-error','category-edit-error','category-order-error','message'])$(id).textContent='';
    render();$('account-name').textContent='';$('access-mode').textContent='';document.body.classList.remove('is-viewer');
    $('app-view').hidden=true;$('login-view').hidden=false;$('login').hidden=false;$('boot-message').textContent='パスキーを使ってログインしてください。';$('login').removeAttribute('aria-busy');$('passkey-login-label').textContent='パスキーでログイン';setBusy(false);
    if(broadcast)channel?.postMessage('session-changed');
  }
  function observeExpiry(expiresAt){clearTimeout(expiryTimer);if(session&&Number.isFinite(expiresAt)){session.expiresAt=expiresAt;expiryTimer=setTimeout(async()=>{if(session?.expiresAt*1000<=Date.now()){resetSession();return;}const generation=sessionGeneration;try{const value=await api('/session');currentGeneration(generation);showSession(value);}catch{if(generation===sessionGeneration)resetSession();}},Math.min(86400000,Math.max(0,expiresAt*1000-Date.now())));}}
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&session?.expiresAt*1000<=Date.now())resetSession();});
  async function api(path,body,asBlob=false){
    const generation=sessionGeneration,controller=new AbortController();pendingRequests.add(controller);
    try{
      let response;try{response=await fetch(`/household/api${path}`,{method:body===undefined?'GET':'POST',credentials:'same-origin',signal:controller.signal,headers:{...(session?.sessionContext?{'X-Household-Session':session.sessionContext}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...(!document.hidden&&Date.now()-activity<60000?{'X-Troom-Activity':'foreground'}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});}catch{currentGeneration(generation);throw new Error('通信できませんでした。入力は保持されています。もう一度お試しください。');}
      currentGeneration(generation);
      if([401,403].includes(response.status)){resetSession();throw Object.assign(new Error('パスキーでログインしてください。'),{status:response.status});}
      if(asBlob&&response.ok){const blob=await response.blob();currentGeneration(generation);return blob;}
      const result=await response.json().catch(()=>{throw new Error('応答を読み取れませんでした。もう一度お試しください。');});currentGeneration(generation);
      if(!response.ok)throw Object.assign(new Error(result.error||'処理を完了できませんでした。'),{status:response.status});
      const expires=Number(response.headers.get('X-Troom-Session-Expires'));if(expires){observeExpiry(expires);if(path==='/session'||path==='/passkey/handoff')result.expiresAt=expires;}
      return result;
    }finally{pendingRequests.delete(controller);}
  }
  function showSession(value){if(session?.sessionContext!==value.sessionContext){cancelKeySharing();encryptedLedger?.clear();encryptedLedger=null;}session=value;observeExpiry(value.expiresAt);document.body.classList.toggle('is-viewer',value.role!=='owner');$('account-name').textContent=value.displayName;$('access-mode').textContent=value.role==='owner'?'編集可能':'閲覧専用';$('login-view').hidden= !value.cryptoRequired;$('app-view').hidden=Boolean(value.cryptoRequired);}
  async function prepareEncryption(prf){
    const generation=sessionGeneration;if(!session?.cryptoRequired)return;
    const {createEncryptedLedger}=await import('./encrypted-ledger.mjs');currentGeneration(generation);
    if(prf){
      const {prepareAutomaticKeys}=await import('./automatic-keys.mjs');currentGeneration(generation);
      const prepared=await prepareAutomaticKeys(api,session,prf,()=>currentGeneration(generation));currentGeneration(generation);
      cancelKeySharing();encryptedLedger?.clear();session.keyBundle=prepared.keyBundle;encryptedLedger=createEncryptedLedger(api,session);
      await encryptedLedger.unlock(prf,prepared.privateKey);
    }else if(!encryptedLedger)encryptedLedger=createEncryptedLedger(api,session);
    currentGeneration(generation);
  }
  async function load(refreshKeys=false){const generation=sessionGeneration;await prepareEncryption();const result=encryptedLedger?await encryptedLedger.load():await api('/data');currentGeneration(generation);data=result.data;assetPoints=result.assetHistory||[];revision=result.revision;render();$('message').textContent='';$('login-view').hidden=true;$('app-view').hidden=false;scheduleKeySharing(refreshKeys,generation);}

  async function mutate(operation,value,expectedRevision=revision,requestId=crypto.randomUUID()){if(encryptedLedger)await encryptedLedger.mutate(data,operation,value,expectedRevision,requestId);else await api('/mutate',{operation,value,expectedRevision,requestId});await load();channel?.postMessage('changed');}
  const formValues=form=>Object.fromEntries(new FormData(form));
  function ask(title,copy,action){$('confirm-title').textContent=title;$('confirm-copy').textContent=copy;$('confirm-error').textContent='';confirmation=action;nav.open('confirm-dialog');}
  nav.register('confirm-dialog',{blocked:()=>busy,guard:()=>!busy,onClose:()=>{confirmation=null;}});
  $('confirm-cancel').onclick=()=>nav.close('confirm-dialog');
  $('confirm-ok').onclick=async()=>{if(busy||!confirmation)return;const action=confirmation,generation=sessionGeneration;setBusy(true);try{await action();currentGeneration(generation);setBusy(false);if($('confirm-dialog').open)await nav.close('confirm-dialog',{force:true});}catch(error){report(error,'confirm-error',generation);if(error.status===409)confirmation=null;}finally{if(generation===sessionGeneration)setBusy(false);}};
  function editor(id,formId,serialize,save,afterClose){
    const form=$(formId),e={form,serialize,initial:'',id:null,expectedRevision:0,requestId:null};editors.set(id,e);
    nav.register(id,{blocked:()=>busy,guard:()=>{if(busy)return false;if(e.initial===serialize())return true;ask('入力内容を破棄しますか？','保存していない入力内容があります。',async()=>{await nav.close('confirm-dialog',{force:true});await nav.close(id,{force:true});});return false;},onClose:()=>{const recordId=e.id;form.reset();e.initial=serialize();e.id=null;e.requestId=null;markDirty();afterClose?.(recordId);}});
    for(const event of ['input','change'])form.addEventListener(event,()=>{e.requestId=null;markDirty();});
    form.onsubmit=async event=>{event.preventDefault();if(busy||!form.reportValidity())return;const generation=sessionGeneration;e.requestId||=crypto.randomUUID();$(formId.replace('-form','-error')).textContent='';setBusy(true);try{await save(e);currentGeneration(generation);setBusy(false);await nav.close(id,{force:true});}catch(error){report(error,formId.replace('-form','-error'),generation);}finally{if(generation===sessionGeneration)setBusy(false);}};
    return e;
  }
  function open(id,e,recordId){e.id=recordId||crypto.randomUUID();e.expectedRevision=revision;e.requestId=null;e.initial=e.serialize();$(id.replace('-dialog','-error')).textContent='';nav.open(id);markDirty();}
  for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>nav.close(b.dataset.close);
  const entryForm=$('entry-form');
  function entryValue(){const v=formValues(entryForm);return {...v,amount:moneyNumber(field(entryForm,'amount'))};}
  const entryEditor=editor('entry-dialog','entry-form',()=>JSON.stringify(entryValue()),e=>mutate('transaction.save',{...entryValue(),id:e.id},e.expectedRevision,e.requestId));
  function fillEntryCategories(parentId){
    const type=field(entryForm,'type').value;
    const parents=classification.majors.filter(major=>major.type===type&&classification.children.get(major.id).length);
    options($('entry-parent'),parents.map(major=>[major.id,major.name]),parents.length?undefined:'分類がありません');
    if(parents.some(major=>major.id===parentId))$('entry-parent').value=parentId;
    const children=classification.children.get($('entry-parent').value)||[];
    options(field(entryForm,'categoryId'),children.map(minor=>[minor.id,minor.name]),children.length?undefined:'設定から分類を追加してください');
  }
  function openEntry(record){if(session?.role!=='owner'||record?.type==='transfer')return;entryForm.reset();$('entry-title').textContent=record?'インプットを編集':'インプット';field(entryForm,'date').value=record?.date||today();field(entryForm,'type').value=record?.type||'expense';const category=record?categoryFor(record):null;fillEntryCategories(category?.major.id);if(record){for(const key of ['amount','description','notes'])field(entryForm,key).value=record[key]??'';field(entryForm,'categoryId').value=category?.minor.id||'';}formatMoney(field(entryForm,'amount'));open('entry-dialog',entryEditor,record?.id);}
  field(entryForm,'type').onchange=()=>fillEntryCategories();$('entry-parent').onchange=()=>fillEntryCategories($('entry-parent').value);$('add-entry').onclick=()=>openEntry();
  const accountForm=$('account-form');
  function updateItemControls(){const rows=[...$('account-items').children];for(const [i,row]of rows.entries()){row.querySelector('[data-move=up]').disabled=busy||i===0;row.querySelector('[data-move=down]').disabled=busy||i===rows.length-1;}}
  function moveItem(row,direction){const focus=document.activeElement,other=direction<0?row.previousElementSibling:row.nextElementSibling;if(!other)return;if(direction<0)other.before(row);else other.after(row);accountEditor.requestId=null;updateItemControls();markDirty();focus?.focus({preventScroll:true});}
  function itemRow(item={id:crypto.randomUUID(),name:'',amount:0}){
    const row=el('div',undefined,'item-editor');row.dataset.id=item.id;
    for(const [name,label,value]of [['name','内訳名',item.name],['amount','残高（円）',item.amount]]){const l=el('label',label),i=el('input');i.dataset.field=name;i.type='text';i.value=value;i.required=true;if(name==='amount'){i.dataset.money='signed';i.inputMode='decimal';formatMoney(i);}else i.maxLength=80;l.append(i);row.append(l);}
    const actions=el('div',undefined,'item-actions');for(const [direction,label,text]of [[-1,'上へ移動','↑'],[1,'下へ移動','↓']]){const b=button(text,()=>moveItem(row,direction));b.dataset.move=direction<0?'up':'down';b.setAttribute('aria-label',label);actions.append(b);}
    actions.append(button('削除',()=>ask('この内訳を削除しますか？',row.querySelector('[data-field=name]').value||'名称未入力の内訳',()=>{row.remove();accountEditor.requestId=null;updateItemControls();markDirty();}),'danger'));row.append(actions);$('account-items').append(row);updateItemControls();
  }
  function accountValue(){const v=formValues(accountForm);return {...v,items:[...$('account-items').children].map(row=>({id:row.dataset.id,name:row.querySelector('[data-field=name]').value,amount:moneyNumber(row.querySelector('[data-field=amount]'))}))};}
  const accountEditor=editor('account-dialog','account-form',()=>JSON.stringify(accountValue()),e=>mutate('account.save',{...accountValue(),id:e.id},e.expectedRevision,e.requestId));
  let editingAccount=null;
  function fillBalance(items){$('account-items').replaceChildren();for(const item of items)itemRow(item);}
  function openAccount(record){
    if(session?.role!=='owner')return;
    editingAccount=record||null;accountForm.reset();$('account-title').textContent=record?'口座と残高を編集':'口座を作成';
    field(accountForm,'name').value=record?.name||'';field(accountForm,'type').value=record?.type||'その他';
    field(accountForm,'asOf').max=today();field(accountForm,'asOf').value=today();field(accountForm,'asOf').readOnly=true;
    options($('balance-history'),[...(record?.balances||[])].reverse().map(b=>[b.date,`${b.date} 時点`]),'新しい基準日の残高を入力');$('balance-history').value='';
    fillBalance(record?.items||[{id:crypto.randomUUID(),name:'残高',amount:0}]);open('account-dialog',accountEditor,record?.id);
  }
  $('balance-history').onchange=()=>{
    const date=$('balance-history').value,selected=editingAccount?.balances?.find(b=>b.date===date);
    if(selected){field(accountForm,'asOf').value=date;fillBalance(selected.items);}else{field(accountForm,'asOf').value=today();fillBalance(editingAccount?.items||[{id:crypto.randomUUID(),name:'残高',amount:0}]);}
    accountEditor.requestId=null;markDirty();
  };
  field(accountForm,'asOf').addEventListener('change',()=>{const selected=editingAccount?.balances?.find(b=>b.date===field(accountForm,'asOf').value);if(selected){fillBalance(selected.items);$('balance-history').value=selected.date;}else $('balance-history').value='';markDirty();});
  $('add-account').onclick=()=>openAccount();$('add-item').onclick=()=>{itemRow();accountEditor.requestId=null;markDirty();};
  function cell(row,value,cls=''){const td=el('td',value,cls);row.append(td);return td;}
  function categoryLabel(name){
    const label=el('span',undefined,'category-label'),mark=el('span',undefined,'category-mark');
    mark.setAttribute('aria-hidden','true');label.append(mark,el('span',name));return label;
  }
  const categoryDetailDialog=$('category-detail-dialog');
  const categoryDetailRows=$('category-detail-rows');
  const categoryDetailScroll=$('category-detail-scroll');
  const categoryDetailMore=$('category-detail-more');
  let categorySummary,categoryDetail;

  function clearCategoryDetail(){
    categoryDetail=null;
    categoryDetailRows.replaceChildren();
    for(const id of ['category-detail-path','category-detail-title','category-detail-count','category-detail-total'])$(id).textContent='';
    categoryDetailMore.hidden=true;
  }
  function renderCategoryDetail(selection){
    if(!session||selection.criteria!==categorySummary?.criteria)return false;
    const group=categorySummary.groups.get(selection.majorId);
    const child=group?.children.get(selection.minorId);
    if(!child)return false;

    categoryDetail=selection;
    const type=group.type==='income'?'収入':'支出';
    $('category-detail-path').textContent=group.name===type?type:type+' / '+group.name;
    $('category-detail-title').textContent=child.name+'の明細';
    $('category-detail-count').textContent=categorySummary.periodLabel+'・'+child.entries.length+'件';
    $('category-detail-total').textContent=money(child.total);
    const fragment=document.createDocumentFragment();
    for(const entry of child.entries.slice(0,selection.limit)){
      const row=el('tr');
      row.dataset.id=entry.id;
      cell(row,entry.date);
      const content=cell(row);
      content.append(el('span',entry.description||'（未入力）'));
      if(entry.notes)content.append(el('div',entry.notes,'muted small category-detail-note'));
      cell(row,money(entry.amount),'numeric');
      fragment.append(row);
    }
    categoryDetailRows.replaceChildren(fragment);
    categoryDetailMore.hidden=child.entries.length<=selection.limit;
    return true;
  }
  nav.register('category-detail-dialog',{
    capture:()=>categoryDetail,
    restore:renderCategoryDetail,
    scrollRoots:()=>[categoryDetailScroll],
    onClose:()=>{
      const trigger=categorySummary?.groups.get(categoryDetail?.majorId)?.children.get(categoryDetail?.minorId)?.trigger;
      clearCategoryDetail();
      const group=trigger?.closest('details');
      (group?.open?trigger:group?.querySelector('summary'))?.focus({preventScroll:true});
    },
  });
  categoryDetailMore.onclick=()=>{
    if(categoryDetail)renderCategoryDetail({...categoryDetail,limit:categoryDetail.limit+200});
  };
  function renderCategorySummary(groups,income,expense,criteria,periodLabel){
    categorySummary={groups,criteria,periodLabel};
    const root=$('category-summary'),openGroups=new Set([...root.querySelectorAll('details[open]')].map(n=>n.dataset.categoryId));
    const byAmount=(a,b)=>Number(a.name.startsWith('その他'))-Number(b.name.startsWith('その他'))||b.total-a.total||a.name.localeCompare(b.name,'ja');
    root.replaceChildren();
    for(const [type,title,total]of [['income','収入',income],['expense','支出',expense]]){
      const section=el('section',undefined,'panel category-summary-group'),heading=el('div',undefined,'category-summary-heading'),h=el('h4',title);
      h.id=`category-${type}-title`;section.setAttribute('aria-labelledby',h.id);section.dataset.type=type;
      heading.append(h,el('strong',money(total)));section.append(heading);
      const values=[...groups.values()].filter(g=>g.type===type).sort(byAmount);
      if(!values.length)section.append(el('p','記録なし。','category-empty muted small'));
      for(const group of values){
        const details=el('details',undefined,'category-stat'),summary=el('summary');details.dataset.type=type;details.dataset.category=group.name;details.dataset.categoryId=group.id;
        details.open=openGroups.has(group.id);summary.append(categoryLabel(group.name),el('strong',money(group.total)));details.append(summary);
        const list=el('ul',undefined,'category-breakdown');list.setAttribute('aria-label',`${group.name}の内訳`);
        for(const [minorId,child] of [...group.children].sort(([,a],[,b])=>byAmount(a,b))){
          const row=el('li');
          const trigger=button(undefined,()=>{
            if(busy||categoryDetailDialog.open)return;
            const selection={majorId:group.id,minorId,criteria,limit:200};
            if(!renderCategoryDetail(selection))return;
            categoryDetailScroll.scrollTop=0;
            trigger.focus({preventScroll:true});
            if(!nav.open('category-detail-dialog'))clearCategoryDetail();
          },'category-detail-trigger');
          trigger.setAttribute('aria-haspopup','dialog');
          trigger.append(categoryLabel(child.name),el('span',money(child.total),'numeric'));
          child.trigger=trigger;
          row.append(trigger);
          list.append(row);
        }
        details.append(list);section.append(details);
      }
      root.append(section);
    }
  }
  function renderTransactions(){
    const period = $('period').value;
    const yearMode = $('period-mode').value === 'year';
    const selectedYear = period.slice(0,4);
    const prefix = yearMode ? selectedYear : period;
    const priorMonth = yearMode ? null : previousMonth(period);
    const priorYear = String(Number(selectedYear) - 1).padStart(4,'0');
    const priorYearPrefix = yearMode ? priorYear : priorYear + period.slice(4);
    const parentFilter = $('category-filter').value;
    const query = $('search').value.normalize('NFKC').toLocaleLowerCase();
    const rows = [];
    let priorMonthNet = null, priorYearNet = null, earlierMonthsNet = 0;

    for (const transaction of data.transactions) {
      const month = transaction.date.slice(0,7);
      const selected = month.startsWith(prefix);
      const inPriorMonth = month === priorMonth;
      const inPriorYear = month.startsWith(priorYearPrefix);
      const earlierThisYear = !yearMode && month.startsWith(selectedYear) && month < period;
      if (!(selected || inPriorMonth || inPriorYear || earlierThisYear)) continue;

      const category = categoryFor(transaction);
      const matches = (!parentFilter || category?.major.id === parentFilter) &&
        (!query || `${transaction.description} ${transaction.notes} ${category?.major.name || ''} ${category?.minor.name || ''}`
          .normalize('NFKC').toLocaleLowerCase().includes(query));
      if (selected && matches) rows.push(transaction);
      if (transaction.type === 'transfer') continue;

      // A period with a ledger entry can have a filtered balance of zero.
      const amount = transaction.type === 'income' ? transaction.amount : -transaction.amount;
      const filteredAmount = matches ? amount : 0;
      if (inPriorMonth) priorMonthNet = (priorMonthNet ?? 0) + filteredAmount;
      if (inPriorYear) priorYearNet = (priorYearNet ?? 0) + filteredAmount;
      if (earlierThisYear) earlierMonthsNet += filteredAmount;
    }
    rows.sort((a,b)=>a.date.localeCompare(b.date)||(a.registrationOrder??0)-(b.registrationOrder??0)||a.id.localeCompare(b.id));
    const entryCount=rows.filter(t=>t.type===entryType).length;
    for(const b of document.querySelectorAll('[data-entry-type]'))b.setAttribute('aria-pressed',String(b.dataset.entryType===entryType));
    const criteria=JSON.stringify([prefix,query,parentFilter,entryType]);if(criteria!==entryCriteria){visibleEntries=200;entryCriteria=criteria;}
    let index=0,income=0,expense=0;const groups=new Map(),root=$('entries'),fragment=document.createDocumentFragment();
    for(const t of rows){const c=categoryFor(t),legacy=t.type==='transfer';if(!legacy){
        if(t.type==='income')income+=t.amount;else expense+=t.amount;
        const name=c?.major.name||'その他',key=c?.major.id||t.type;
        if(!groups.has(key))groups.set(key,{id:key,name,type:t.type,total:0,children:new Map()});
        const group=groups.get(key),childKey=c?.minor.id||'other';group.total+=t.amount;
        if(!group.children.has(childKey))group.children.set(childKey,{name:c?.minor.name||'その他',total:0,entries:[]});
        const child=group.children.get(childKey);
        child.total+=t.amount;
        child.entries.push(t);
      }
      if(t.type!==entryType||index++>=visibleEntries)continue;
      const tr=el('tr');tr.dataset.id=t.id;cell(tr,t.date);cell(tr,t.description||'（未入力）','description');cell(tr,legacy?'過去の振替（集計外）':(c?.major.name||'その他')+' / '+(c?.minor.name||'その他'));cell(tr,(t.type==='income'?'＋':t.type==='expense'?'−':'')+money(t.amount),'numeric');cell(tr,t.notes,'notes');
      if(session?.role==='owner'){const actions=cell(tr,undefined,'row-actions');if(!legacy)actions.append(button('編集',()=>openEntry(t)));actions.append(button('削除',()=>{const expected=revision,id=crypto.randomUUID();ask('この明細を削除しますか？',t.date+'\n'+t.description+'\n'+money(t.amount),()=>mutate('transaction.delete',{id:t.id},expected,id));},'danger'));}
      ['日付','利用先・相手先','分類','金額','支払方法・摘要','操作'].forEach((label,i)=>{if(tr.cells[i])tr.cells[i].dataset.label=label;});fragment.append(tr);
    }
    root.replaceChildren(fragment);$('more-entries').hidden=entryCount<=visibleEntries;$('entry-display').textContent=entryCount?`${Math.min(entryCount,visibleEntries)} / ${entryCount}件を表示`:'';
    const net = income - expense;
    $('income').textContent = money(income);
    $('expense').textContent = money(expense);
    $('net').textContent = money(net);
    $('net-month-over-month').textContent = balanceDifference(net, priorMonthNet);
    $('net-year-over-year').textContent = balanceDifference(net, priorYearNet);
    $('net-year-to-date').textContent = money(net + earlierMonthsNet);
    $('empty-entries').hidden=entryCount>0;$('entry-count').textContent=rows.length+'件';
    const periodLabel=yearMode?selectedYear+'年':period.replace('-','年')+'月';
    renderCategorySummary(groups,income,expense,JSON.stringify([prefix,query,parentFilter]),periodLabel);
  }
  async function setAccountArchived(account, listArchived, trigger) {
    if (busy || session?.role !== 'owner') return;
    const generation = sessionGeneration;
    let focusTarget = trigger;
    $('message').textContent = '';
    setBusy(true);
    try {
      await mutate('account.archive', {id:account.id, listArchived});
      currentGeneration(generation);
      if (listArchived) $('account-archive').open = true;
      const list = $(listArchived ? 'archived-accounts' : 'accounts');
      focusTarget = list.querySelector('.account-archive-action');
      $('message').textContent = listArchived ? '口座をアーカイブしました。' : '口座を一覧に戻しました。';
    } catch (error) {
      report(error, 'message', generation);
    } finally {
      if (generation === sessionGeneration) {
        setBusy(false);
        focusTarget?.focus();
      }
    }
  }
  function renderAccounts() {
    const activeList = $('accounts'), archiveList = $('archived-accounts'), archive = $('account-archive');
    activeList.replaceChildren();
    archiveList.replaceChildren();
    let total = 0;
    for (const account of [...data.accounts].sort((a,b)=>totals(b)-totals(a))) {
      const balance = totals(account), archived = isAccountListArchived(account);
      total += balance;
      const card = el('article', undefined, 'panel account-card'), header = el('header'), title = el('div');
      title.append(el('h3', account.name), el('span', account.type, 'muted small'));
      header.append(title);
      if (session?.role === 'owner') {
        const actions = el('div', undefined, 'actions');
        actions.append(button('編集', () => openAccount(account)));
        if (account.id === DEPRECIATION_ACCOUNT_ID) {
          const label = archived ? '口座一覧に戻す' : 'アーカイブする';
          actions.append(button(label, event => setAccountArchived(account, !archived, event.currentTarget), 'account-archive-action'));
        }
        header.append(actions);
      }
      card.append(header, el('p', money(balance), 'total'),
        el('p', account.balances?.length ? `${account.balances.at(-1).date} 時点` : '基準日未入力', 'muted small'));
      for (const item of account.items) {
        const row = el('div', undefined, 'item');
        row.append(el('span', item.name), el('strong', money(item.amount)));
        card.append(row);
      }
      (archived ? archiveList : activeList).append(card);
    }
    $('current-assets').textContent = money(total);
    const empty = $('empty-accounts');
    empty.hidden = activeList.childElementCount > 0;
    empty.textContent = data.accounts.length ? '通常の口座一覧に表示する口座はありません。' : '口座を作成して、残高を入力してください。';
    const archiveCount = archiveList.childElementCount;
    $('account-archive-count').textContent = `${archiveCount}件`;
    $('empty-archived-accounts').hidden = archiveCount > 0;
    archive.hidden = !data.accounts.some(account => account.id === DEPRECIATION_ACCOUNT_ID);
    if (archive.hidden) archive.open = false;
  }
  function points(){return assetPoints;}
  assetChart=TRoomAssetChart.create({root:$('chart'),month:$('chart-month'),value:$('chart-value'),change:$('chart-change'),live:$('chart-live')});
  function renderAssets(){
    const all=points();$('asset-incomplete').textContent=all.some(s=>s.missing?.length)?'基準日未入力の口座がある月は、資産合計を表示できません。口座画面で残高の基準日を入力してください。':'';
    const series=all.map(s=>({...s,value:s.total})).filter(s=>Number.isFinite(s.value));
    const periods=TRoomAssetChart.availablePeriods(all),controls=$('chart-periods');if(!periods.some(p=>p.key===chartPeriod))chartPeriod='all';
    if([...controls.children].map(b=>b.dataset.chartPeriod).join(',')!==periods.map(p=>p.key).join(',')){controls.replaceChildren();for(const p of periods){const b=button(p.label,()=>{chartPeriod=p.key;renderAssets();});b.dataset.chartPeriod=p.key;controls.append(b);}}
    for(const b of controls.children)b.setAttribute('aria-pressed',String(b.dataset.chartPeriod===chartPeriod));
    const months=TRoomAssetChart.periodPoints(all,chartPeriod),wanted=new Set(months.map(s=>s.month)),values=series.filter(s=>wanted.has(s.month));
    $('chart-range').textContent=values.length?`${values[0].month.replace('-','年')}月〜${values.at(-1).month.replace('-','年')}月・${values.length}件の月末記録`:'表示する記録がありません。';
    assetChart.update(values,series,chartPeriod);
    const root=$('snapshots'),openYears=new Set([...root.querySelectorAll('details[open]')].map(d=>d.dataset.year)),rendered=root.childElementCount>0;root.replaceChildren();const groups=new Map();
    for(const s of [...values].reverse()){const year=s.month.slice(0,4);if(!groups.has(year))groups.set(year,[]);groups.get(year).push(s);}
    for(const [year,records]of groups){const group=el('details',undefined,'panel snapshot-year');group.dataset.year=year;group.open=rendered?openYears.has(year):year===values.at(-1).month.slice(0,4);const summary=el('summary');summary.append(el('span',`${year}年`),el('span',`${records.length}件`,'muted small'));group.append(summary);
      const table=el('table',undefined,'snapshot-table'),head=el('thead'),headers=el('tr'),body=el('tbody');for(const label of ['月末','資産合計','基準日・記録'])headers.append(el('th',label));head.append(headers);table.append(head,body);
      for(const s of records){const tr=el('tr');tr.dataset.month=s.month;cell(tr,s.date);cell(tr,money(s.value),'numeric');const dates=s.accounts.map(a=>a.asOf).filter(Boolean).sort();const source=s.sourceAsOf||(dates.length?(dates[0]===dates.at(-1)?dates[0]:`${dates[0]}〜${dates.at(-1)}`):'');cell(tr,`${s.derived?'自動集計':s.historical?'過去の記録':'保存済み記録'}${source?`・${source}時点`:''}${s.provisional||s.date>today()?'（月末前）':''}`,'snapshot-source');body.append(tr);}group.append(table);root.append(group);
    }
    $('empty-assets').hidden=values.length>0;$('asset-record-count').textContent=`${values.length}件`;
  }

  function renderCategories(){
    const root=$('categories');
    root.replaceChildren();
    for(const major of classification.majors){
      const row=el('div',undefined,'category-group');
      row.append(el('strong',major.name));
      for(const minor of classification.children.get(major.id))row.append(el('span',minor.name,'category-chip'));
      root.append(row);
    }
    if($('category-manage-dialog').open)renderCategoryManager();
    updateCategoryDelete();
  }
  function render(){
    classification=categoryCatalog(data);
    options($('category-filter'),classification.majors.map(major=>[major.id,major.name]),'すべて');
    renderTransactions();renderAccounts();renderAssets();renderCategories();showView();
  }
  function showView(){const view=['transactions','accounts','assets','settings'].includes(location.hash.slice(1))?location.hash.slice(1):'transactions';for(const page of document.querySelectorAll('.page'))page.hidden=page.id!==`view-${view}`;for(const b of document.querySelectorAll('[data-view]')){if(b.dataset.view===view)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}if(view==='assets')assetChart.resize();}
  for(const b of document.querySelectorAll('[data-view]'))b.onclick=()=>{if(location.hash!==`#${b.dataset.view}`)history.pushState({...history.state,householdView:b.dataset.view},'',`#${b.dataset.view}`);showView();};window.addEventListener('popstate',showView);
  for(const b of document.querySelectorAll('[data-entry-type]'))b.onclick=()=>{if(busy||entryType===b.dataset.entryType)return;entryType=b.dataset.entryType;renderTransactions();};
  $('more-entries').onclick=()=>{visibleEntries+=200;renderTransactions();};
  $('period').value=today().slice(0,7);for(const id of ['period','period-mode','category-filter'])$(id).onchange=renderTransactions;$('search').oninput=renderTransactions;
  $('search-clear').onclick = () => {
    const search = $('search');
    search.value = '';
    renderTransactions();
    search.focus({ preventScroll: true });
  };

  const categoryForm=$('category-edit-form');
  const categoryTypeNames={income:'収入',expense:'支出'};
  function focusCategoryAction(key,type='expense'){
    // The shared dialog manager restores the parent scroll position and its default focus first.
    queueMicrotask(()=>{
      if(!$('category-manage-dialog').open)return;
      const list=$('category-manage-list');
      const origin=[...list.querySelectorAll('[data-category-action]')].find(node=>node.dataset.categoryAction===key);
      (origin||list.querySelector('[data-category-action="add-'+type+'"]'))?.focus({preventScroll:true});
    });
  }
  const categoryEditor=editor('category-edit-dialog','category-edit-form',()=>JSON.stringify(formValues(categoryForm)),e=>{
    const {major,type}=categoryEditContext;
    return mutate('category.save',{id:e.id,...formValues(categoryForm),...(major?{level:'major',type}:{})},e.expectedRevision,e.requestId);
  },id=>{
    const {parentId,origin,type}=categoryEditContext;
    const minor=classification.minorById.get(id);
    focusCategoryAction(minor?.parentId===parentId&&minor?'edit-'+id:origin,type);
    categoryEditContext=null;
  });

  function updateCategoryDelete(){
    const id=categoryEditor.id;
    const record=classification.majorById.get(id)||classification.minorById.get(id);
    const reason=categoryDeleteReason(record,classification);
    $('category-delete-section').hidden=!record;
    $('category-delete').disabled=busy||!record||Boolean(reason);
    $('category-delete-reason').textContent=reason;
  }
  function updateCategoryEditNotice(){
    const record=classification.minorById.get(categoryEditor.id)||classification.majorById.get(categoryEditor.id);
    const moved=record?.parentId && record.parentId!==field(categoryForm,'parentId').value;
    $('category-edit-notice').textContent=record?.usage==='used' ? (moved
      ? '大項目を変えると、過去の明細も移動先の大項目で集計されます。'
      : '名前を変えると、過去の明細にも反映されます。') : '';
  }
  field(categoryForm,'parentId').addEventListener('change',updateCategoryEditNotice);
  function openCategory({record,major=false,type,parentId,origin}){
    if(busy||session?.role!=='owner')return;
    categoryEditContext={major,type,parentId,origin};
    categoryForm.reset();
    const label=major?'大項目':'中項目', parentSelect=field(categoryForm,'parentId');
    $('category-edit-title').textContent=label+(record?'を編集':'を追加');
    $('category-name-label').textContent=label+'の名前';
    $('category-parent-field').hidden=major;
    $('category-name-field').classList.toggle('wide',major);
    parentSelect.disabled=major;
    options(parentSelect,classification.majors.filter(row=>row.type===type).map(row=>[row.id,row.name]));
    parentSelect.value=parentId||'';
    const name=field(categoryForm,'name');
    name.maxLength=major?50:60;
    name.value=record?.name||'';
    open('category-edit-dialog',categoryEditor,record?.id);
    name.focus();
    updateCategoryDelete();
    updateCategoryEditNotice();
  }
  function categoryAction(label,key,action){
    const control=button(label,action);
    control.dataset.categoryAction=key;
    control.disabled=busy;
    return control;
  }

  function renderCategoryManager(){
    const root=$('category-manage-list');
    root.replaceChildren();
    for(const [type,title] of Object.entries(categoryTypeNames)){
      const parents=classification.majors.filter(major=>major.type===type);
      const section=el('section',undefined,'category-manage-section'), heading=el('div',undefined,'category-manage-heading');
      heading.append(el('h3',title));
      if(parents.length>1)heading.append(categoryAction('並び替え','order-'+type,()=>openCategoryOrder(type,parents,title+'の大項目')));
      section.append(heading);
      for(const major of parents){
        const group=el('details',undefined,'category-manage-group'), children=classification.children.get(major.id);
        group.name='household-major';
        group.open=major.id===categoryParentOpen;
        group.addEventListener('toggle',()=>{
          if(!group.isConnected)return;
          if(group.open)categoryParentOpen=major.id;
          else if(categoryParentOpen===major.id)categoryParentOpen=null;
        });
        const summary=el('summary',major.name);summary.dataset.categoryAction='group-'+major.id;group.append(summary);
        const actions=el('div',undefined,'category-manage-actions');
        actions.append(categoryAction('大項目を編集','edit-'+major.id,()=>openCategory({record:major,major:true,type,origin:'group-'+major.id})));
        if(children.length>1)actions.append(categoryAction('並び替え','order-'+major.id,()=>openCategoryOrder(major.id,children,major.name+'の中項目')));
        group.append(actions);
        const list=el('ul',undefined,'category-manage-minors');
        for(const minor of children){
          const li=el('li');
          li.append(categoryAction(minor.name,'edit-'+minor.id,()=>openCategory({record:minor,type,parentId:major.id,origin:'group-'+major.id})));
          list.append(li);
        }
        if(children.length)group.append(list);
        group.append(categoryAction('＋ 中項目を追加','add-'+major.id,()=>openCategory({type,parentId:major.id,origin:'add-'+major.id})));
        section.append(group);
      }
      section.append(categoryAction('＋ 大項目を追加','add-'+type,()=>openCategory({major:true,type,origin:'add-'+type})));
      root.append(section);
    }
  }
  nav.register('category-manage-dialog',{blocked:()=>busy,guard:()=>!busy,onClose:()=>{
    categoryParentOpen=null;
    $('category-manage-list').replaceChildren();
  }});
  $('edit-categories').onclick=()=>{
    if(busy||session?.role!=='owner')return;
    renderCategoryManager();
    nav.open('category-manage-dialog');
  };

  $('category-delete').onclick=()=>{
    if($('category-delete').disabled)return;
    const id=categoryEditor.id,record=classification.majorById.get(id)||classification.minorById.get(id);
    const expected=categoryEditor.expectedRevision,requestId=crypto.randomUUID();
    ask('この分類を削除しますか？',record.name,async()=>{
      await mutate('category.delete',{id},expected,requestId);
      await nav.close('confirm-dialog',{force:true});setBusy(false);await nav.close('category-edit-dialog',{force:true});
    });
  };

  const categoryOrderList=$('category-order-list');
  const categoryOrderValue=()=>[...categoryOrderList.children].map(row=>row.dataset.id);
  const categoryOrderEditor=editor('category-order-dialog','category-order-form',()=>JSON.stringify(categoryOrderValue()),
    e=>mutate('category.reorder',{scope:categoryOrderScope,ids:categoryOrderValue()},e.expectedRevision,e.requestId),
    ()=>{focusCategoryAction('order-'+categoryOrderScope);categoryOrderScope=null;categoryOrderList.replaceChildren();});
  function updateCategoryOrderControls(){
    for(const row of categoryOrderList.children){
      row.querySelector('[data-move=up]').disabled=busy||!row.previousElementSibling;
      row.querySelector('[data-move=down]').disabled=busy||!row.nextElementSibling;
    }
  }
  function openCategoryOrder(scope,items,title){
    if(busy||session?.role!=='owner')return;
    categoryOrderScope=scope;
    $('category-order-title').textContent=title+'を並び替え';
    categoryOrderList.replaceChildren();
    for(const item of items){
      const row=el('li');row.dataset.id=item.id;row.append(el('span',item.name));
      const actions=el('div',undefined,'category-order-actions');
      for(const [direction,glyph,label] of [['up','↑','上へ移動'],['down','↓','下へ移動']]){
        const move=button(glyph,()=>{
          const sibling=direction==='up'?row.previousElementSibling:row.nextElementSibling;
          if(!sibling||busy)return;
          if(direction==='up')sibling.before(row);else sibling.after(row);
          categoryOrderEditor.requestId=null;
          updateCategoryOrderControls();markDirty();
          (move.disabled?row.querySelector('button:not(:disabled)'):move).focus({preventScroll:true});
        });
        move.dataset.move=direction;move.setAttribute('aria-label',item.name+'を'+label);
        actions.append(move);
      }
      row.append(actions);categoryOrderList.append(row);
    }
    updateCategoryOrderControls();
    open('category-order-dialog',categoryOrderEditor);
  }
  async function download(path,filename){if(busy)return;const generation=sessionGeneration;setBusy(true);try{const blob=encryptedLedger?new Blob([path==='/backup'?JSON.stringify(await encryptedLedger.backup()):encryptedLedger.csv(data)],{type:path==='/backup'?'application/json':'text/csv;charset=utf-8'}):await api(path,undefined,true);currentGeneration(generation);const url=URL.createObjectURL(blob),a=el('a');downloadUrls.add(url);a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>{URL.revokeObjectURL(url);downloadUrls.delete(url);},10000);}catch(error){report(error,'message',generation);}finally{if(generation===sessionGeneration)setBusy(false);}};
  $('export-csv').onclick=()=>download('/export.csv',`家計簿-明細-${today()}.csv`);$('export-backup').onclick=()=>download('/backup',`家計簿-バックアップ-${today()}.json`);
  $('restore-file').onchange=async()=>{const generation=sessionGeneration;restoreFile=null;$('restore').disabled=true;$('restore-preview').textContent='';const file=$('restore-file').files[0];if(!file)return;try{if(file.size>(session?.cryptoRequired?32:12)*1024*1024)throw new Error('バックアップのファイルサイズが上限を超えています。');let value=JSON.parse(await file.text());if(encryptedLedger)value={format:'troom-household',version:2,data:await encryptedLedger.readBackup(value)};currentGeneration(generation);if(value.format!=='troom-household'||![1,2].includes(value.version)||!value.data)throw new Error('家計簿のバックアップファイルを選んでください。');for(const key of ['accounts','transactions','snapshots','historical','categories'])if(!Array.isArray(value.data[key]))throw new Error('バックアップの形式を確認してください。');restoreFile=value;$('restore-preview').textContent=`口座 ${value.data.accounts.length}件・明細 ${value.data.transactions.length}件・月末記録 ${value.data.snapshots.length+value.data.historical.length}件`;$('restore').disabled=false;}catch(error){report(error,'restore-preview',generation);}};
  $('maintenance-preview').onclick=async()=>{if(busy)return;const generation=sessionGeneration;setBusy(true);try{const plan=await api('/maintenance/preview');currentGeneration(generation);cleanupPlan=plan;$('maintenance-summary').textContent=`90日以上前の再送履歴: ${plan.requestCount}件、30日以上前の未使用世代: ${plan.datasetCount}世代（${plan.recordCount}件）。1回の上限は履歴1,000件・10世代です。`;$('maintenance-apply').hidden=!plan.requestCount&&!plan.datasetCount;}catch(error){report(error,'message',generation);}finally{if(generation===sessionGeneration)setBusy(false);}};
  $('maintenance-apply').onclick=()=>{if(!cleanupPlan||busy)return;const plan=cleanupPlan,requestId=crypto.randomUUID();ask('古い履歴を整理しますか？',$('maintenance-summary').textContent+' 整理した履歴と未使用世代は元に戻せません。',async()=>{await api('/maintenance',{requestId,expectedRevision:plan.revision,planFingerprint:plan.planFingerprint,confirmCleanup:true});cleanupPlan=null;$('maintenance-apply').hidden=true;$('maintenance-summary').textContent='整理しました。';await load();channel?.postMessage('changed');});};
  $('restore').onclick=()=>{if(!restoreFile||busy)return;const saved=restoreFile,expected=revision,id=crypto.randomUUID();ask('バックアップを復元しますか？',`${$('restore-preview').textContent}\n現在の家計データを、このバックアップの内容へ切り替えます。削除保護のある分類は引き継ぎます。`,async()=>{if(encryptedLedger)await encryptedLedger.restore(saved.data,expected,id);else await api('/restore',{requestId:id,expectedRevision:expected,backup:saved});restoreFile=null;$('restore-file').value='';$('restore-preview').textContent='';await load();channel?.postMessage('changed');});};
  $('login').onclick=async()=>{if(busy)return;const generation=sessionGeneration;let auth,issued=false;$('login-error').textContent='';$('passkey-login-label').textContent='確認中…';setBusy(true);try{auth=await TRoomPasskeys.authenticate('household',links=>TRoomPasskeys.chooseLinkDialog(links,'household'));currentGeneration(generation);showSession(await api('/passkey/handoff',{handoffToken:auth.handoff.handoffToken}));issued=true;channel?.postMessage('session-changed');if(session.cryptoRequired){if(!auth.prfOutput)throw new Error('この環境ではパスキーによる暗号鍵の解除を利用できません。対応するブラウザでお試しください。');$('boot-message').textContent='家計データを安全に準備しています…';await prepareEncryption(auth.prfOutput);}await load();}catch(error){if(generation===sessionGeneration&&issued){await api('/logout',{}).catch(()=>{});if(generation===sessionGeneration){resetSession();$('login-error').textContent=error.message;}}else report(error,'login-error',generation);}finally{auth?.prfOutput?.fill(0);if(generation===sessionGeneration){$('passkey-login-label').textContent='パスキーでログイン';setBusy(false);}}};
  $('logout').onclick=async()=>{if(busy)return;setBusy(true);try{await api('/logout',{});}catch(error){if(!error.discarded)$('login-error').textContent='ログアウトの通信を完了できませんでした。この画面の家計データは消去しました。';}finally{resetSession(true);}};
  $('refresh').onclick=async()=>{const generation=sessionGeneration;setBusy(true);try{await load(true);}catch(error){report(error,'message',generation);}finally{if(generation===sessionGeneration)setBusy(false);}};
  for(const type of ['pointerdown','keydown','touchstart','wheel'])window.addEventListener(type,event=>{if(event.isTrusted)activity=Date.now();},{passive:true,capture:true});
  channel&&(channel.onmessage=event=>{if(event.data==='session-changed'){resetSession();return;}if(session)$('message').textContent='別の画面で状態が変わりました。「最新の状態に更新」で確認してください。';});
  window.addEventListener('troom-session-expired',()=>resetSession());
  window.addEventListener('troom-session-renewed',event=>observeExpiry(event.detail.expiresAt));
  document.addEventListener('troom:before-auto-update',event=>{if(busy||$('date-wheel-dialog').open||$('troom-calendar-dialog').open)event.preventDefault();});
  window.addEventListener('beforeunload',event=>{if(busy||[...editors].some(([id,e])=>$(id).open&&e.initial!==e.serialize())){event.preventDefault();event.returnValue='';}});
  (async()=>{try{showSession(await api('/session'));await load();}catch(error){$('boot-message').textContent=error.status===401?'パスキーを使ってログインしてください。':error.message;$('login').hidden=false;}})();
})();
