import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyData,defaultCategories,orderedCategories,dataFromRecords,records,mutateData,backup,restoreInput,csv,categoryCatalog,protectRestoredCategories} from '../src/domain.js';
await import('../public/asset-chart.js');
const chart=globalThis.TRoomAssetChart;

test('category display order matches ME without renumbering IDs or losing legacy categories',()=>{
  const categories=defaultCategories();
  assert.deepEqual([...new Set(orderedCategories([...categories].reverse()).map(c=>c.parent))],['収入','食費','現金・カード','交通費','趣味・娯楽','日用品','衣服・美容','特別な支出','交際費','住宅','水道・光熱費','自動車','保険','税・社会保障','教養・教育','通信費','健康・医療','その他','未分類']);
  assert.equal(categories.find(c=>c.parent==='日用品').id,'builtin-2-0');
  assert.equal(categories.find(c=>c.parent==='未分類').id,'builtin-18-0');
  assert.deepEqual(restoreInput(backup(emptyData())),emptyData());
});

test('other subcategories stay last after additions, renames, reads and backup restoration',()=>{
  let data=emptyData();
  for(const [parent,name] of [['交際費','会食費'],['交際費','その他会食費'],['交際費','手土産代'],['通信費','端末代'],['収入','副業']]){
    data=mutateData(data,'category.save',{id:crypto.randomUUID(),parent,name});
  }
  const added=data.categories.find(c=>c.name==='手土産代');
  data=mutateData(data,'category.save',{...added,name:'贈答品'});
  const expected=['交際費','飲み会','プレゼント代','御祝・御見舞・香典','特別接待交際費','会食費','贈答品','その他交際費','その他会食費'];

  for(const state of [data,dataFromRecords(records(data).reverse()),restoreInput(backup(data))]){
    const catalog=categoryCatalog(state), children=parent=>catalog.children.get(catalog.majors.find(major=>major.name===parent).id);
    assert.deepEqual(children('交際費').map(c=>c.name),expected);
    for(const parent of ['通信費','収入']){
      const rows=children(parent),firstOther=rows.findIndex(c=>c.name.startsWith('その他'));
      assert.ok(firstOther>0);assert.ok(rows.slice(firstOther).every(c=>c.name.startsWith('その他')));
    }
    assert.equal(catalog.minorById.get(added.id).name,'贈答品');
  }
});

test('new income and expense records are included and independent from account selection; legacy backups retain their meaning',()=>{
  const data=emptyData(),category=data.categories.find(c=>c.type==='expense');
  const entry={id:crypto.randomUUID(),date:'2026-09-01',type:'expense',categoryId:category.id,amount:1234,description:'Synthetic',included:false};
  const next=mutateData(data,'transaction.save',entry);
  assert.equal(next.transactions[0].included,true);assert.equal(next.transactions[0].accountId,null);assert.equal(next.transactions[0].toAccountId,null);
  assert.throws(()=>mutateData(data,'transaction.save',{...entry,type:'transfer'}),{status:400});
  const uncategorized=mutateData(data,'transaction.save',{...entry,categoryId:'builtin-18-0'});
  assert.equal(uncategorized.transactions[0].categoryId,data.categories.find(c=>c.parent==='その他'&&c.name==='その他').id);
  const legacy=backup({...data,transactions:[entry]});assert.equal(restoreInput(legacy).transactions[0].included,false);
  assert.match(csv(restoreInput(legacy)),/"1","2026-09-01"/);
});

test('reordering account items persists stable IDs and amounts without changing prior dates or household transactions',()=>{
  const row={id:crypto.randomUUID(),name:'Synthetic bank',type:'bank',items:[{id:crypto.randomUUID(),name:'A',amount:100},{id:crypto.randomUUID(),name:'B',amount:-25}]};
  const data=mutateData(emptyData(),'account.save',{...row,asOf:'2026-09-01'});
  const next=mutateData(data,'account.save',{...data.accounts[0],asOf:'2026-09-30',items:[...row.items].reverse()});
  assert.deepEqual(next.accounts[0].items,[...row.items].reverse());
  assert.deepEqual(next.accounts[0].balances[0].items,row.items);
  assert.equal(next.accounts[0].items.reduce((s,i)=>s+i.amount,0),75);
  assert.deepEqual(next.transactions,data.transactions);assert.deepEqual(restoreInput(backup(next)),next);
});

test('comparisons use exact calendar offsets and never fill missing months or confuse zero with missing',()=>{
  const points=Array.from({length:25},(_,i)=>({month:chart.monthAt(chart.monthIndex('2024-09')+i),value:i*100}));
  const selected=points.at(-1);
  for(const [period,offset,label]of [['1',1,'前月末比'],['3',3,'3ヶ月前の月末比'],['6',6,'6ヶ月前の月末比'],['12',12,'1年前の月末比'],['24',24,'2年前の月末比']]){
    const result=chart.periodComparison(points,selected,period,points[0].month);assert.equal(result.value,offset*100);assert.equal(result.label,label);
  }
  assert.equal(chart.periodComparison(points,selected,'all',points[0].month).value,2400);
  assert.equal(chart.periodComparison(points,points[0],'all',points[0].month).value,0);
  assert.equal(chart.periodComparison(points.filter(p=>p.month!=='2026-06'),selected,'3',points[0].month).value,null);
  assert.equal(chart.periodComparison(points,selected,'36',points[0].month).value,null);
});


test('unreferenced legacy standard and custom categories can be deleted without blocking backup restore',()=>{
  const initial=emptyData();
  const custom={id:crypto.randomUUID(),parent:'食費',name:'旧独自分類',type:'expense',builtin:false};
  initial.categories.push(custom);
  const catalog=categoryCatalog(initial);
  const major=catalog.majors.find(row=>row.name==='食費');
  const children=catalog.children.get(major.id);
  assert.throws(()=>mutateData(initial,'category.delete',{id:major.id}),/中項目が残っている/);
  const withoutChildren=children.reduce((data,{id})=>mutateData(data,'category.delete',{id}),initial);
  const deleted=mutateData(withoutChildren,'category.delete',{id:major.id});
  const restored=restoreInput(backup(deleted));
  for(const state of [restored,protectRestoredCategories(restored,initial)]){
    const remaining=categoryCatalog(state);
    assert.equal(remaining.majorById.has(major.id),false);
    assert.ok(children.every(({id})=>!remaining.minorById.has(id)));
  }
});

test('category IDs survive renames, moves and sorting; history survives reclassification and deletion',()=>{
  const id=()=>crypto.randomUUID();
  const initial=emptyData();
  const legacy=categoryCatalog(initial), food=legacy.majors.find(major=>major.name==='食費');
  const staple=legacy.children.get(food.id)[0];
  const newParent={id:id(),level:'major',type:'expense',name:'嗜好品'};
  const destination={id:id(),level:'major',type:'expense',name:'外出'};
  const child={id:id(),parentId:newParent.id,name:'散歩'};
  let state=mutateData(initial,'category.save',newParent);
  state=mutateData(state,'category.save',destination);
  state=mutateData(state,'category.save',child);
  assert.throws(()=>mutateData(state,'category.delete',{id:newParent.id}),/中項目が残っている/);
  const unused={id:id(),parentId:newParent.id,name:'未使用'};
  state=mutateData(state,'category.save',unused);
  state=mutateData(state,'category.delete',{id:unused.id});
  assert.equal(categoryCatalog(state).minorById.has(unused.id),false);
  const unusedMajor={id:id(),level:'major',type:'expense',name:'一時'};
  state=mutateData(state,'category.save',unusedMajor);
  state=mutateData(state,'category.delete',{id:unusedMajor.id});
  assert.equal(categoryCatalog(state).majorById.has(unusedMajor.id),false);
  const entry={id:id(),date:'2026-09-01',type:'expense',categoryId:child.id,amount:400,description:'購入先',notes:'摘要本文'};
  state=mutateData(state,'transaction.save',entry);
  state=mutateData(state,'category.save',{...newParent,name:'趣味の品'});
  state=mutateData(state,'category.save',{...child,name:'散策'});
  assert.match(csv(state),/"趣味の品","散策","摘要本文"/);
  assert.equal(state.transactions[0].categoryId,child.id);
  assert.equal(state.transactions[0].notes,entry.notes);

  const ids=categoryCatalog(state).majors.filter(row=>row.type==='expense').map(row=>row.id).reverse();
  assert.throws(()=>mutateData(state,'category.reorder',{scope:'expense',ids:ids.slice(1)}),{status:400});
  state=mutateData(state,'category.reorder',{scope:'expense',ids});
  assert.deepEqual(categoryCatalog(dataFromRecords(records(state).reverse())).majors.filter(row=>row.type==='expense').map(row=>row.id),ids);
  state=mutateData(state,'category.save',{...child,name:'散策',parentId:destination.id});
  assert.match(csv(state),/"外出","散策","摘要本文"/);
  assert.throws(()=>mutateData(state,'category.delete',{id:newParent.id}),/過去に明細で使われた/);
  const earlier={...entry,id:id(),date:'2025-12-31'};
  state=mutateData(state,'transaction.save',earlier);
  state=mutateData(state,'transaction.save',{...entry,categoryId:staple.id});
  assert.throws(()=>mutateData(state,'category.delete',{id:child.id}),/明細で使用中/);
  state=mutateData(state,'transaction.save',{...earlier,categoryId:staple.id});
  const removed=mutateData(state,'category.delete',{id:child.id});
  assert.equal(categoryCatalog(removed).minorById.has(child.id),false);
  assert.deepEqual(restoreInput(backup(removed)).transactions,state.transactions);
  state=mutateData(state,'transaction.delete',{id:entry.id});
  state=mutateData(state,'transaction.delete',{id:earlier.id});
  const past=protectRestoredCategories(restoreInput(backup(initial)),state);
  for(const id of [newParent.id,destination.id,food.id]){
    assert.throws(()=>mutateData(past,'category.delete',{id}),/過去に明細で使われた/);
  }
  for(const id of [child.id,staple.id]){
    assert.equal(categoryCatalog(past).minorById.get(id).usage,'used');
    assert.equal(categoryCatalog(mutateData(past,'category.delete',{id})).minorById.has(id),false);
  }
  assert.equal(past.transactions.length,0);
  assert.equal(categoryCatalog(restoreInput(backup(past))).resolve(child.id).major.id,destination.id);
});

test('renamed standard categories and legacy unclassified entries keep their IDs and validate on restore',()=>{
  const initial=emptyData();
  const catalog=categoryCatalog(initial), original=catalog.resolve('builtin-18-0');
  initial.transactions.push({id:crypto.randomUUID(),date:'2026-09-01',type:'expense',categoryId:'builtin-18-0',amount:50});
  assert.throws(()=>mutateData(initial,'category.delete',{id:original.minor.id}),/明細で使用中/);
  let state=mutateData(initial,'category.save',{...original.major,name:'その他の出費'});
  state=mutateData(state,'category.save',{...original.minor,name:'分類保留'});
  const restored=restoreInput(backup(state));
  assert.equal(restored.transactions[0].categoryId,'builtin-18-0');
  assert.match(csv(restored),/"その他の出費","分類保留"/);
  assert.throws(()=>mutateData(restored,'category.delete',{id:original.minor.id}),/明細で使用中/);
  const afterDelete=mutateData(restored,'transaction.delete',{id:restored.transactions[0].id});
  const removed=mutateData(afterDelete,'category.delete',{id:original.minor.id});
  assert.equal(categoryCatalog(restoreInput(backup(removed))).resolve('builtin-18-0'),null);
});

test('an unused Other category is optional unless legacy unclassified entries refer to it',()=>{
  const initial=emptyData(), legacyId='builtin-18-0';
  const other=categoryCatalog(initial).resolve(legacyId).minor;
  const deleted=mutateData(initial,'category.delete',{id:other.id});
  const saved=restoreInput(backup(deleted));
  assert.equal(categoryCatalog(saved).resolve(legacyId),null);
  assert.ok(saved.categories.some(row=>row.id===legacyId));
  const entry={id:crypto.randomUUID(),date:'2026-09-01',type:'expense',categoryId:legacyId,amount:50};
  assert.throws(()=>restoreInput(backup({...deleted,transactions:[entry]})),/分類の形式・参照/);
  const restored=restoreInput({...backup({...initial,transactions:[entry]}),version:1});
  assert.equal(categoryCatalog(restored).resolve(legacyId).minor.id,other.id);
});
