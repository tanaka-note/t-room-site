import assert from 'node:assert/strict';
import {resolve} from 'node:path';

export async function verifyCategoryManagement(browser,url,owner,chooseDate,screens){
  for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:950},...(width<700?{isMobile:true,hasTouch:true}:{})});
    const page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const manager=page.locator('#category-manage-dialog'), editor=page.locator('#category-edit-dialog');
    const nameField=editor.locator('[name=name]'), order=page.locator('#category-order-dialog');
    const confirm=page.locator('#confirm-dialog'), summary=manager.locator('summary');
    const majorName='分類検証'+width, renamed='履歴分類'+width;
    const used='使用済み'+width, unused='未使用'+width;
    const legacyUnused=width<700?'デザート他':'無人・自動販売機';
    const exact=(root,role,name)=>root.getByRole(role,{name,exact:true});
    const groupTitle=name=>new RegExp("^"+name+"$");
    const openGroup=name=>summary.filter({hasText:groupTitle(name)}).click();
    const group=name=>manager.locator('details').filter({has:page.locator('summary').filter({hasText:groupTitle(name)})});
    async function save(name){await nameField.fill(name);await exact(editor,'button','保存').click();await editor.waitFor({state:'hidden'});}
    try{
      await page.goto(url+'#settings');await page.locator('#app-view').waitFor({state:'visible'});
      assert.equal(await page.locator('#categories button').count(),0);
      assert.equal(await page.locator('#view-settings #category-form').count(),0);
      await page.locator('#edit-categories').click();
      await openGroup('食費');
      await exact(group('食費'),'button',legacyUnused).click();
      assert.equal(await page.locator('#category-delete').isEnabled(),true);
      await page.locator('#category-delete').click();await confirm.waitFor({state:'visible'});
      await page.locator('#confirm-ok').click();await editor.waitFor({state:'hidden'});
      assert.equal(await exact(group('食費'),'button',legacyUnused).count(),0);
      const expense=manager.locator('section').filter({has:exact(page,'heading','支出')});
      await exact(expense,'button','＋ 大項目を追加').click();
      await save(majorName);
      await openGroup(majorName);
      for(const title of [used,unused]){
        await exact(group(majorName),'button','＋ 中項目を追加').click();await save(title);
        await exact(group(majorName),'button',title).waitFor({state:'visible'});
      }

      await exact(group(majorName),'button',unused).click();
      await nameField.fill(unused+'編集中');
      await page.keyboard.press('Escape');await confirm.waitFor({state:'visible'});
      await page.locator('#confirm-cancel').click();await confirm.waitFor({state:'hidden'});
      assert.equal(await nameField.inputValue(),unused+'編集中');
      await page.locator('#category-delete').click();await confirm.waitFor({state:'visible'});
      await page.goBack();await confirm.waitFor({state:'hidden'});
      assert.equal(await editor.isVisible(),true);
      await page.locator('#category-delete').click();await page.locator('#confirm-ok').click();await editor.waitFor({state:'hidden'});
      assert.equal(await exact(group(majorName),'button',unused).count(),0);

      const state=await owner.state();
      const child=state.data.categories.find(row=>row.name===used);
      const entryId=crypto.randomUUID();
      const response=await owner.mutate('transaction.save',{id:entryId,date:'2026-09-15',type:'expense',categoryId:child.id,amount:300,description:'分類確認 '+width,notes:'摘要本文'});
      assert.equal(response.status,200);
      await page.locator('#category-manage-dialog [data-close]').click();await manager.waitFor({state:'hidden'});
      await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/data')),page.locator('#refresh').click()]);
      await page.locator('#edit-categories').click();
      await openGroup(majorName);
      await exact(group(majorName),'button',used).click();
      assert.equal(await page.locator('#category-delete').isDisabled(),true);
      assert.match(await page.locator('#category-delete-reason').textContent(),/明細で使用中/);
      assert.match(await page.locator('#category-edit-notice').textContent(),/過去の明細にも反映/);
      await editor.screenshot({path:resolve(screens,'category-used-'+width+'.png')});
      await save(renamed);
      assert.equal(await exact(group(majorName),'button',renamed).evaluate(node=>node===document.activeElement),true);

      await exact(group(majorName),'button','大項目を編集').click();
      await save(majorName+'改');
      const current=group(majorName+'改');
      await exact(current,'button','＋ 中項目を追加').click();await save(unused);
      await exact(current,'button','並び替え').click();
      const up=exact(order,'button',unused+'を上へ移動');
      await up.focus();await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');await confirm.waitFor({state:'visible'});
      await page.locator('#confirm-cancel').click();await confirm.waitFor({state:'hidden'});
      await exact(order,'button','保存').click();await order.waitFor({state:'hidden'});
      assert.deepEqual(await current.locator('ul button').allTextContents(),[unused,renamed]);

      await manager.locator('[data-category-action="order-expense"]').click();
      const majorRow=order.locator('li').filter({hasText:majorName+'改'});
      const before=await majorRow.evaluate(node=>node.previousElementSibling.querySelector('span').textContent);
      await exact(order,'button',majorName+'改を上へ移動').click();
      assert.equal(await majorRow.evaluate(node=>node.nextElementSibling.querySelector('span').textContent),before);
      await exact(order,'button','保存').click();await order.waitFor({state:'hidden'});
      await manager.locator('[data-close]').click();await manager.waitFor({state:'hidden'});
      const reopened=await context.newPage();
      reopened.on('pageerror',e=>errors.push(e.message));
      try{
        await reopened.goto(url+'#settings');
        await reopened.locator('#categories').getByText(renamed,{exact:true}).waitFor({state:'visible'});
        assert.equal(await reopened.locator('#categories').getByText(legacyUnused,{exact:true}).count(),0);
        const saved=await reopened.locator('#categories .category-group').filter({
          has:reopened.getByText(majorName+'改',{exact:true})
        }).locator('.category-chip').allTextContents();
        assert.deepEqual(saved,[unused,renamed]);
        await reopened.locator('[data-view=transactions]').click();
        const labels=await reopened.locator('#category-filter option').allTextContents();
        assert.equal(labels[labels.indexOf(majorName+'改')+1],before);
      }finally{await reopened.close();}

      await page.locator('[data-view=transactions]').click();
      await chooseDate(page,'period','2026-09');
      const categorySelect=page.locator('#category-filter');
      await categorySelect.selectOption({label:majorName+'改'});
      const row=page.locator('#entries tr').filter({hasText:'分類確認 '+width});
      assert.match(await row.textContent(),new RegExp(majorName+'改 / '+renamed+'.*摘要本文'));
      assert.equal(await page.locator('.category-stat>summary .category-label').textContent(),majorName+'改');
      await page.locator('#add-entry').click();
      await page.locator('#entry-parent').selectOption({label:majorName+'改'});
      assert.deepEqual(await page.locator('#entry-form [name=categoryId] option').allTextContents(),[unused,renamed]);
      await page.keyboard.press('Escape');
      await page.locator('#confirm-ok').click();
      await page.locator('#entry-dialog').waitFor({state:'hidden'});

      await exact(row,'button','編集').click();
      await page.locator('#entry-form [name=categoryId]').selectOption({label:unused});
      await page.locator('#entry-form [type=submit]').click();
      await page.locator('#entry-dialog').waitFor({state:'hidden'});
      assert.ok((await row.textContent()).includes(majorName+'改 / '+unused));

      await page.locator('[data-view=settings]').click();
      if(width<700)await page.setViewportSize({width:320,height:950});
      await page.locator('#edit-categories').click();
      await openGroup(majorName+'改');
      await exact(group(majorName+'改'),'button','並び替え').click();
      assert.match(await order.locator('h2').textContent(),new RegExp(majorName+'改'));
      await order.locator('.dialog-heading [data-close]').click();await order.waitFor({state:'hidden'});
      await exact(current,'button',renamed).click();
      assert.equal(await page.locator('#category-delete').isEnabled(),true);
      await page.locator('#category-delete').click();await confirm.waitFor({state:'visible'});
      await page.locator('#confirm-ok').click();await editor.waitFor({state:'hidden'});
      assert.deepEqual(await current.locator('ul button').allTextContents(),[unused]);
      const saved=(await owner.state()).data;
      assert.equal(saved.categories.some(category=>category.id===child.id),false);
      assert.equal(saved.transactions.find(entry=>entry.id===entryId).categoryId,saved.categories.find(category=>category.name===unused).id);
      await openGroup('食費');
      await exact(group('食費'),'button','食料品').click();
      await save('食料品（検証）');
      await exact(group('食費'),'button','食料品（検証）').click();
      await save('食料品');
      await exact(group('食費'),'button','食料品').click();
      assert.ok(await editor.evaluate(node=>node.scrollWidth<=node.clientWidth));
      await page.mouse.click(2,2);await editor.waitFor({state:'hidden'});
      assert.equal(await manager.isVisible(),true);
      await exact(group('食費'),'button','食料品').click();
      await page.evaluate(()=>dispatchEvent(new Event('troom-session-expired')));
      await page.locator('#login-view').waitFor({state:'visible'});
      assert.equal(await manager.isVisible(),false);
      assert.equal(await editor.isVisible(),false);
      assert.equal(await nameField.inputValue(),'');
      assert.ok(!(await page.locator('body').textContent()).includes(majorName+'改'));
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
  const context=await browser.newContext({extraHTTPHeaders:{'X-Fixture-Role':'viewer'}});
  try{
    const page=await context.newPage();
    await page.goto(url+'#settings');await page.locator('#app-view').waitFor({state:'visible'});
    assert.equal(await page.locator('#edit-categories').isVisible(),false);
    assert.equal(await page.locator('#categories button').count(),0);
  }finally{await context.close();}
}
