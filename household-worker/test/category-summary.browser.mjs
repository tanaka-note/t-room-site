import assert from 'node:assert/strict';
import {resolve} from 'node:path';

const yen=n=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY',maximumFractionDigits:0}).format(n).normalize('NFKC');

export async function verifyCategorySummary(browser,url,initial,chooseDate,screens){
 for(const role of ['owner','viewer'])for(const width of [1440,390]){
  const state=structuredClone(initial),category=(parent,name)=>state.data.categories.find(c=>c.parent===parent&&(!name||c.name===name)).id;
  const entry=(id,date,parent,amount,name,description='Sort sample')=>({id,date,categoryId:category(parent,name),type:parent==='収入'?'income':'expense',amount,description,notes:'',included:true});
  state.data.transactions=[entry('a','2026-09-30','食費',100,'食費'),entry('b','2026-09-29','交通費',3000),entry('c','2026-09-28','日用品',3000),{...entry('d','2026-09-20','食費',3900,'外食','Sample restaurant'),notes:'クレジットカード'},entry('e','2026-09-01','収入',5000,'給与'),entry('f','2026-08-01','交通費',10000),entry('g','2026-09-30','住宅',1000,undefined,'Other sample'),entry('h','2026-09-01','収入',1000,'賞与'),{id:'legacy-transfer',date:'2026-09-30',type:'transfer',amount:99999,description:'Legacy transfer',notes:''}];
  const context=await browser.newContext({viewport:{width,height:900},extraHTTPHeaders:{'X-Fixture-Role':role},...(width<700?{isMobile:true,hasTouch:true}:{})}),page=await context.newPage();
  try{
   const errors=[];page.on('pageerror',e=>errors.push(e.message));let writes=0;page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes++;});
   await page.route('**/household/api/data',route=>route.fulfill({json:state}));await page.goto(url);await page.locator('#app-view').waitFor({state:'visible'});await chooseDate(page,'period','2026-09');
   const names=(type='expense')=>page.locator(`.category-summary-group[data-type=${type}] .category-stat>summary>.category-label`).allTextContents();
   const amounts=async(type='expense')=>(await page.locator(`.category-summary-group[data-type=${type}] .category-stat>summary>strong`).allTextContents()).map(v=>v.normalize('NFKC'));
   const group=(name,type='expense')=>page.locator(`.category-summary-group[data-type=${type}] .category-stat`).filter({has:page.locator('summary>.category-label').filter({hasText:new RegExp(`^${name}$`)})});
   const children=name=>group(name).locator('.category-detail-trigger>.category-label').allTextContents();
   const childAmounts=async name=>(await group(name).locator('.category-breakdown .numeric').allTextContents()).map(v=>v.normalize('NFKC'));
   assert.deepEqual(await names('income'),['収入']);assert.deepEqual(await names(),['食費','交通費','日用品','住宅']);assert.deepEqual(await amounts(),[4000,3000,3000,1000].map(yen));
   assert.equal(await page.locator('#category-summary .category-summary-group').count(),2);assert.equal((await page.locator('.category-summary-group[data-type=income] .category-summary-heading>strong').textContent()).normalize('NFKC'),yen(6000));
   assert.equal((await page.locator('.category-summary-group[data-type=expense] .category-summary-heading>strong').textContent()).normalize('NFKC'),yen(11000));
   const food=group('食費'),summary=food.locator('summary');assert.equal(await food.getAttribute('open'),null);
   await summary.focus();await page.keyboard.press('Enter');assert.notEqual(await food.getAttribute('open'),null);assert.equal(await food.locator('ul').isVisible(),true);
   assert.deepEqual(await children('食費'),['外食','食費']);assert.deepEqual(await childAmounts('食費'),[3900,100].map(yen));
   assert.equal(await food.locator('summary .category-mark').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(223, 77, 78)');assert.equal(await food.locator('li .category-mark').first().evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(223, 77, 78)');
   await summary.focus();await page.keyboard.press('Space');assert.equal(await food.getAttribute('open'),null);await summary.click();
   await page.locator('#category-summary').screenshot({path:resolve(screens,`category-summary-${role}-${width}.png`)});
   const detail=page.locator('#category-detail-dialog');
   const close=detail.getByRole('button',{name:'閉じる'});
   const detailIds=()=>detail.locator('tbody tr').evaluateAll(rows=>rows.map(row=>row.dataset.id));
   const restaurant=food.getByRole('button',{name:/^外食/});
   await restaurant.scrollIntoViewIfNeeded();
   const pagePosition=await page.evaluate(()=>scrollY);
   if(width<700)await restaurant.tap();
   else{await restaurant.focus({preventScroll:true});await page.keyboard.press('Enter');}
   await detail.waitFor();
   assert.equal(await detail.getByRole('heading',{name:'外食の明細'}).count(),1);
   assert.deepEqual(await detailIds(),['d']);
   assert.equal(await detail.locator('#category-detail-count').textContent(),'2026年09月・1件');
   assert.equal((await detail.locator('#category-detail-total').textContent()).normalize('NFKC'),yen(3900));
   assert.equal(await detail.getByText('Sample restaurant',{exact:true}).count(),1);
   assert.equal(await detail.getByText('クレジットカード',{exact:true}).count(),1);
   await page.goBack();
   await detail.waitFor({state:'hidden'});
   assert.notEqual(await food.getAttribute('open'),null);
   assert.equal(await restaurant.evaluate(node=>node===document.activeElement),true);
   assert.equal(await page.evaluate(()=>scrollY),pagePosition);
   await page.goForward();
   await detail.waitFor();
   assert.deepEqual(await detailIds(),['d']);
   await page.keyboard.press('Escape');
   await detail.waitFor({state:'hidden'});
   await page.locator('#period-mode').selectOption('year');assert.deepEqual(await names(),['交通費','食費','日用品','住宅']);assert.equal((await amounts())[0],yen(13000));assert.notEqual(await food.getAttribute('open'),null);
   const transport=group('交通費');
   await transport.locator('summary').click();
   await transport.getByRole('button').click();
   await detail.waitFor();
   assert.deepEqual(await detailIds(),['f','b']);
   assert.equal(await detail.locator('#category-detail-count').textContent(),'2026年・2件');
   const detailBox=await detail.boundingBox();
   if(width<700)await page.touchscreen.tap(3,detailBox.y+20);
   else await page.mouse.click(3,detailBox.y+20);
   await detail.waitFor({state:'hidden'});
   await page.locator('#period-mode').selectOption('month');await page.locator('#search').fill('外食');assert.deepEqual(await names(),['食費']);assert.deepEqual(await childAmounts('食費'),[yen(3900)]);assert.equal((await food.locator('summary>strong').textContent()).normalize('NFKC'),yen(3900));
   await restaurant.click();
   await detail.waitFor();
   assert.deepEqual(await detailIds(),['d']);
   await close.click();
   await detail.waitFor({state:'hidden'});
   assert.equal(await page.locator('#search').inputValue(),'外食');
   await page.locator('#search').fill('Other sample');assert.deepEqual(await names(),['住宅']);
   await page.locator('#search').fill('');await page.locator('#category-filter').selectOption({label:'食費'});assert.deepEqual(await names(),['食費']);assert.deepEqual(await amounts(),[yen(4000)]);
   await page.locator('#search').fill('No matching sample');assert.deepEqual(await names(),[]);assert.equal(await page.locator('#category-summary .category-empty').count(),2);
   await page.locator('#search').fill('');await page.locator('#category-filter').selectOption('');

   // Dates ascend (1 -> 2 -> 3 -> 5); backdated registrations append within their date.
   // Only unknown legacy records use their former ID order.
   state.data.transactions=[{...entry('a-new','2026-09-01','食費',10),registrationOrder:3},{...entry('z-first','2026-09-01','食費',10),registrationOrder:1},{...entry('middle','2026-09-03','食費',10),registrationOrder:2},entry('old-z','2026-09-01','食費',10),entry('old-a','2026-09-01','食費',10),{...entry('y-two-first','2026-09-02','食費',10),registrationOrder:4},{...entry('b-two-second','2026-09-02','食費',10),registrationOrder:5},{...entry('c-two-backdated','2026-09-02','食費',10),registrationOrder:6},{...entry('five','2026-09-05','食費',10),registrationOrder:7}];
   const expectedOrder=['old-a','old-z','z-first','a-new','y-two-first','b-two-second','c-two-backdated','middle','five'];
   await page.locator('#refresh').click();await page.waitForFunction(()=>document.querySelector('#entry-count').textContent==='9件');
   assert.deepEqual(await page.locator('#entries tr').evaluateAll(nodes=>nodes.map(n=>n.dataset.id)),expectedOrder);
   await page.reload();await page.locator('#app-view').waitFor({state:'visible'});await chooseDate(page,'period','2026-09');
   assert.deepEqual(await page.locator('#entries tr').evaluateAll(nodes=>nodes.map(n=>n.dataset.id)),expectedOrder);

   // Every matching entry contributes even before pagination, including custom subcategories.
   state.data.categories.push({id:'sample-custom',parent:'自動車',name:'検証用の長い独自カテゴリ名と自動車の内訳',type:'expense',builtin:false});
   const gasolineId=category('自動車','ガソリン');
   state.data.transactions=Array.from({length:205},(_,i)=>({...entry(`sample-${String(205-i).padStart(3,'0')}`,'2026-09-01','自動車',10,'ガソリン',`Sample ${i+1}`),categoryId:i%52===0?'sample-custom':gasolineId,registrationOrder:i+1})).reverse();
   await page.locator('#refresh').click();await page.waitForFunction(()=>document.querySelector('#entry-count').textContent==='205件');
   assert.equal(await page.locator('#entries tr').count(),200);assert.equal(await page.locator('#entries tr').first().locator('.description').textContent(),'Sample 1');assert.equal(await page.locator('#entries tr').last().locator('.description').textContent(),'Sample 200');
   const car=group('自動車'),gasoline=car.getByRole('button',{name:/^ガソリン/});
   await car.locator('summary').click();assert.deepEqual(await amounts(),[yen(2050)]);assert.deepEqual(await childAmounts('自動車'),[2010,40].map(yen));
   await gasoline.click();
   await detail.waitFor();
   assert.equal(await detail.locator('tbody tr').count(),200);
   assert.equal(await detail.locator('#category-detail-count').textContent(),'2026年09月・201件');
   assert.equal((await detail.locator('#category-detail-total').textContent()).normalize('NFKC'),yen(2010));
   await detail.getByRole('button',{name:'さらに200件表示'}).click();
   assert.deepEqual(await detailIds(),state.data.transactions.filter(entry=>entry.categoryId===gasolineId).reverse().map(entry=>entry.id));
   const scrollPosition=await detail.locator('#category-detail-scroll').evaluate(node=>{node.scrollTop=500;return node.scrollTop;});
   assert.ok(scrollPosition>0);
   await page.goBack();
   await detail.waitFor({state:'hidden'});
   await page.goForward();
   await detail.waitFor();
   assert.equal(await detail.locator('tbody tr').count(),201);
   assert.equal(await detail.locator('#category-detail-scroll').evaluate(node=>node.scrollTop),scrollPosition);
   await close.click();
   await detail.waitFor({state:'hidden'});
   await page.locator('#more-entries').click();assert.equal(await page.locator('#entries tr').count(),205);assert.equal(await page.locator('#entries tr').last().locator('.description').textContent(),'Sample 205');assert.deepEqual(await amounts(),[yen(2050)]);assert.notEqual(await car.getAttribute('open'),null);
   if(width===390){await page.setViewportSize({width:320,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.locator('#category-summary').screenshot({path:resolve(screens,`category-summary-long-${role}.png`)});}
   await page.locator('#search').fill('Sample 205');
   await gasoline.click();
   await detail.waitFor();
   assert.deepEqual(await detailIds(),['sample-001']);
   assert.equal(await detail.locator('#category-detail-scroll').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
   await close.click();
   await detail.waitFor({state:'hidden'});
   await page.locator('#search').fill('');
   await page.locator('#refresh').click();assert.notEqual(await car.getAttribute('open'),null);
   assert.equal(writes,0);
   await gasoline.click();
   await detail.waitFor();
   await page.evaluate(()=>dispatchEvent(new Event('troom-session-expired')));
   await detail.waitFor({state:'hidden'});
   assert.deepEqual(await detailIds(),[]);
   assert.equal(await detail.locator('#category-detail-title').textContent(),'');
   assert.deepEqual(errors,[]);
  }finally{await context.close();}
 }
}
