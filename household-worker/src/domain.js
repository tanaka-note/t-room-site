export class HttpError extends Error {
  constructor(status, message, code = 'invalid') { super(message); this.status = status; this.code = code; }
}
export function text(value, limit, label = '入力内容', required = true) {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) || (required && !value.trim())) throw new HttpError(400, `${label}を確認してください。`);
  return value.trim();
}
export function uuid(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)) throw new HttpError(400, '操作IDを確認してください。');
  return value;
}
const MAX_AMOUNT = 90_000_000_000;
export function amount(value, signed = false) {
  if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_AMOUNT || (!signed && value <= 0)) throw new HttpError(400, '金額は範囲内の整数で入力してください。');
  return value;
}
export const jstDate = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
export const ASSET_START_MONTH = '2022-06';
export const ACCOUNT_ASSET_PRIORITY_MONTH = '2026-10';
export const DEPRECIATION_ACCOUNT_ID = 'a1df6478-920b-4766-9c09-f082b5fbf272';

// The seed account starts in the archive even in older backups without this setting.
export function isAccountListArchived(account) {
  return account.id === DEPRECIATION_ACCOUNT_ID && account.listArchived !== false;
}
export function date(value) {
  const parsed = typeof value === 'string' ? new Date(`${value}T00:00:00Z`) : new Date(NaN);
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2199-12-31' || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new HttpError(400, '日付を確認してください。');
  return value;
}
export function monthEnd(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value < '1900-01' || value > '2199-12') throw new HttpError(400, '対象月を確認してください。');
  return new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5)), 0)).toISOString().slice(0, 10);
}
const definitions = {
  '収入': ['給与','賞与','売電収入','還付金・手当て等','贈与・援助（現物）','その他入金'],
  '食費': ['食費','食料品','外食','カフェ','デザート他','無人・自動販売機','その他食費'],
  '日用品': ['日用品','ドラッグストア','子育て用品','消耗品','その他日用品'],
  '趣味・娯楽': ['趣味','家族サービス','インドア','アウトドア','映画・音楽・ゲーム','旅行','その他趣味・娯楽'],
  '交際費': ['交際費','飲み会','プレゼント代','御祝・御見舞・香典','特別接待交際費','その他交際費'],
  '交通費': ['電車','バス','タクシー','駐車料金','その他交通費'],
  '衣服・美容': ['衣服','美容院・理髪','化粧品','クリーニング','その他衣服・美容'],
  '健康・医療': ['医療費','薬','フィットネス','その他健康・医療'],
  '自動車': ['ガソリン','駐車場','洗車・クリーニング','自動車保険','自動車税','その他自動車'],
  '教養・教育': ['習いごと','学費','書籍','その他教養・教育'],
  '特別な支出': ['家具家電・修理','その他特別な支出'],
  '現金・カード': ['使途不明金','カード引落し','その他現金・カード'],
  '水道・光熱費': ['電気代','ガス・灯油代','水道代','その他水道・光熱費'],
  '通信費': ['携帯電話','インターネット','情報サービス','その他デバイス','その他通信費'],
  '住宅': ['家賃・地代','ローン返済','管理費・積立金','その他住宅'],
  '税・社会保障': ['所得税・住民税','固定資産税','年金保険料','健康保険','その他税・社会保障'],
  '保険': ['生命保険','医療保険','その他保険'],
  'その他': ['買い物代行','事業経費','ATM手数料','雑費','その他'],
  '未分類': ['未分類']
};
// Money Forward ME's published category order. IDs remain unchanged for existing records/backups.
export const CATEGORY_ORDER = ['収入','食費','現金・カード','交通費','趣味・娯楽','日用品','衣服・美容','特別な支出','交際費','住宅','水道・光熱費','自動車','保険','税・社会保障','教養・教育','通信費','健康・医療','その他','未分類'];
export function orderedCategories(categories) {
  return [...categories].sort((a,b)=>CATEGORY_ORDER.indexOf(a.parent)-CATEGORY_ORDER.indexOf(b.parent)||Number(a.name.startsWith('その他'))-Number(b.name.startsWith('その他'))||Number(b.builtin)-Number(a.builtin)||(a.builtin&&b.builtin?Number(a.id.split('-').at(-1))-Number(b.id.split('-').at(-1)):a.name.localeCompare(b.name,'ja')));
}
export function defaultCategories() {
  return orderedCategories(Object.entries(definitions).flatMap(([parent, names], p) => names.map((name, n) => ({ id: `builtin-${p}-${n}`, parent, name, type: parent === '収入' ? 'income' : 'expense', builtin: true }))));
}
export function emptyData() {
  return { accounts: [], transactions: [], snapshots: [], historical: [], categories: defaultCategories() };
}

export const MAX_CATEGORY_ROWS = 1502;
export const MAX_LEDGER_ROWS = 28902;
const CATEGORY_LIMIT = 500;
const uncategorizedId = 'builtin-18-0';
const otherId = 'builtin-17-4';
const defaultMajors = Object.keys(definitions).slice(0,-1).map((name,index)=>({
  id: 'major-' + index, level: 'major', name, type: name === '収入' ? 'income' : 'expense', usage: 'unknown'
}));
const presetMajors = new Map(defaultMajors.map(row=>[row.name,row]));
const presetMajorOrder = new Map(CATEGORY_ORDER.filter(name=>presetMajors.has(name)).map((name,index)=>[presetMajors.get(name).id,index]));
const presetMajorIds = new Set(defaultMajors.map(row=>row.id));
const standardMinors = new Map(defaultCategories().map(row=>[row.id,row]));
const categoryTypes = ['income','expense'];
const isModern = rows=>rows.some(row=>row?.level || row?.parentId);
const isLegacyUnclassified = row=>!row?.parentId && row?.parent==='未分類';
const compareCategoryId = (a,b)=>a.id.localeCompare(b.id);
const usageRank = {unused:0,unknown:1,used:2};
const categoryError = () => new HttpError(400,'分類の形式・参照を確認してください。');
const orderId = scope=>'category-order-'+scope;
const minorOrder = (a,b)=>Number(a.name.startsWith('その他'))-Number(b.name.startsWith('その他'))
  || Number(standardMinors.has(b.id))-Number(standardMinors.has(a.id))
  || (standardMinors.has(a.id)&&standardMinors.has(b.id) ? Number(a.id.split('-').at(-1))-Number(b.id.split('-').at(-1)) : a.name.localeCompare(b.name,'ja'))
  || a.id.localeCompare(b.id);

function scopeOrder(rows, ordered, fallback) {
  const rank = new Map(ordered?.map((id,index)=>[id,index]));
  return rows.sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity)||fallback(a,b));
}

export function categoryCatalog(data) {
  const rows = data.categories, modern = isModern(rows);
  const majorRows = modern ? rows.filter(row=>row.level==='major') : rows.length ? defaultMajors : [];
  const orders = new Map(rows.filter(row=>row.level==='order').map(row=>[row.scope,row.ids]));
  const hidden = new Set(rows.filter(isLegacyUnclassified).map(row=>row.id));
  const minors = new Map(rows.filter(row=>!row.level && !hidden.has(row.id)).map(row=>[row.id,
    row.parentId ? row : {...row,parentId:presetMajors.get(row.parent)?.id,usage:'unknown'}
  ]));
  const used = new Set(), referencedMinorIds = new Set();
  for (const category of minors.values()) if (category.usage==='used') used.add(category.parentId);
  for (const transaction of data.transactions) {
    const category = minors.get(hidden.has(transaction.categoryId) ? otherId : transaction.categoryId);
    if (category) {
      referencedMinorIds.add(category.id);
      used.add(category.id);
      used.add(category.parentId);
    }
  }
  const withUsage = row=>used.has(row.id) && row.usage!=='used' ? {...row,usage:'used'} : row;
  const majors = categoryTypes.flatMap(type=>scopeOrder(majorRows.filter(row=>row.type===type),orders.get(type),(a,b)=>{
    return (presetMajorOrder.get(a.id)??Infinity)-(presetMajorOrder.get(b.id)??Infinity)||a.name.localeCompare(b.name,'ja')||a.id.localeCompare(b.id);
  })).map(withUsage);
  const majorById = new Map(majors.map(row=>[row.id,row]));
  const minorById = new Map([...minors.values()].map(row=>[row.id,withUsage(row)]));
  const children = new Map(majors.map(row=>[row.id,[]]));
  for (const row of minorById.values()) children.get(row.parentId)?.push(row);
  for (const [parentId,items] of children) scopeOrder(items,orders.get(parentId),minorOrder);
  return {majors,majorById,minorById,children,referencedMinorIds,resolve(id){
    const minor = minorById.get(hidden.has(id) ? otherId : id);
    const major = majorById.get(minor?.parentId);
    return minor && major ? {minor,major} : null;
  }};
}

function categoryChildren(catalog,scope) {
  return categoryTypes.includes(scope) ? catalog.majors.filter(row=>row.type===scope) : catalog.children.get(scope);
}

function saveUsage(rows,catalog,id,upsert) {
  const found = catalog.resolve(id);
  if (!found) return;
  const {major,minor} = found;
  if (rows.find(row=>row.id===major.id)?.usage!=='used') upsert(rows,{...major,usage:'used'});
  if (rows.find(row=>row.id===minor.id)?.usage!=='used') upsert(rows,{id:minor.id,parentId:minor.parentId,name:minor.name,type:major.type,usage:'used'});
}

export function categoryDeleteReason(row,catalog) {
  if (!row) return '';
  if (row.level!=='major') {
    return catalog.referencedMinorIds.has(row.id) ? '明細で使用中のため削除できません。' : '';
  }
  if (row.usage==='used') return '過去に明細で使われたため削除できません。';
  return catalog.children.get(row.id)?.length ? '中項目が残っているため削除できません。' : '';
}

function saveOrder(rows,scope,ids,upsert) {
  upsert(rows,{id:orderId(scope),level:'order',scope,ids});
}

function mutateCategory(next,operation,value,upsert) {
  const rows = next.categories, catalog = categoryCatalog(next);
  const existing = catalog.majorById.get(value?.id) || catalog.minorById.get(value?.id);
  const scopeOf = row=>row.level==='major' ? row.type : row.parentId;
  const idsIn = scope=>categoryChildren(catalog,scope).map(row=>row.id);
  const materialize = ()=>{if (!isModern(rows)) for (const row of catalog.majors) upsert(rows,row);};
  if (operation==='category.delete') {
    if (!existing) { uuid(value?.id); return; }
    const reason = categoryDeleteReason(existing,catalog);
    if (reason) throw new HttpError(400,reason);
    materialize();
    const scope = scopeOf(existing);
    next.categories = rows.filter(row=>row.id!==existing.id && row.id!==orderId(existing.id));
    saveOrder(next.categories,scope,idsIn(scope).filter(id=>id!==existing.id),upsert);
    return;
  }
  if (operation==='category.reorder') {
    const scope = value?.scope, siblings = categoryChildren(catalog,scope), ids = value?.ids;
    if (!siblings || !Array.isArray(ids) || ids.length!==siblings.length || new Set(ids).size!==ids.length || siblings.some(row=>!ids.includes(row.id))) throw categoryError();
    materialize();
    saveOrder(rows,scope,ids,upsert);
    return;
  }

  const major = value?.level==='major';
  const id = existing?.id ?? uuid(value?.id);
  if (existing && major!==(existing.level==='major')) throw categoryError();
  const parent = major ? null : catalog.majorById.get(value.parentId ?? presetMajors.get(value.parent)?.id);
  const type = major ? existing?.type ?? value.type : parent?.type;
  if (!categoryTypes.includes(type) || (existing && type!==existing.type)) throw new HttpError(400,'収入・支出をまたいで分類を移動できません。');
  const name = text(value.name,major ? 50 : 60,major ? '大項目' : '中項目');
  const usage = existing?.usage ?? 'unused';
  const row = major ? {id,level:'major',name,type,usage} : {id,parentId:parent.id,name,type,usage};
  const scope = scopeOf(row), siblings = categoryChildren(catalog,scope);
  if (siblings.some(other=>other.id!==id && normalizedName(other.name)===normalizedName(name))) throw new HttpError(400,'同じ分類が登録されています。');
  if (!existing && (major ? catalog.majors.length : rows.filter(category=>!category.level).length)>=CATEGORY_LIMIT) throw new HttpError(400,'登録件数の上限に達しました。');
  materialize();
  if (!existing || scope!==scopeOf(existing)) {
    // Preserve an explicit order. Otherwise additions follow the initial category order.
    if (rows.some(row=>row.id===orderId(scope)) || existing) saveOrder(rows,scope,[...idsIn(scope),id],upsert);
    if (existing && rows.some(row=>row.id===orderId(scopeOf(existing)))) {
      const previousScope=scopeOf(existing);
      saveOrder(rows,previousScope,idsIn(previousScope).filter(item=>item!==id),upsert);
    }
    if (usage!=='unused') {
      const merged = usageRank[parent.usage]>usageRank[usage] ? parent.usage : usage;
      upsert(rows,{...parent,usage:merged});
      const previousParent=catalog.majorById.get(existing?.parentId);
      if (previousParent?.usage==='used') upsert(rows,previousParent);
    }
  }
  if (existing && scope===scopeOf(existing) && name!==existing.name && !rows.some(row=>row.id===orderId(scope))) saveOrder(rows,scope,idsIn(scope),upsert);
  upsert(rows,row);
}

const normalizedName = name=>name.normalize('NFKC').toLocaleLowerCase('ja');

export function accountInput(input) {
  const items = input?.items;
  if (!Array.isArray(items) || !items.length || items.length > 100) throw new HttpError(400, '口座の内訳は1〜100件で入力してください。');
  const seen = new Set();
  const row = { id: uuid(input.id), name: text(input.name, 80, '口座名'), type: text(input.type || 'その他', 40, '口座の種類'), archived: input.archived === true,
    items: items.map(item => { const id = uuid(item?.id); if (seen.has(id)) throw new HttpError(400, '内訳が重複しています。'); seen.add(id); return { id, name: text(item.name, 80, '内訳名'), amount: amount(item.amount, true) }; }) };
  if (input.historyId) row.historyId = text(input.historyId, 100, '過去チャートの口座');
  if (row.id === DEPRECIATION_ACCOUNT_ID && typeof input.listArchived === 'boolean') row.listArchived = input.listArchived;
  if (input.balances !== undefined) {
    if (!Array.isArray(input.balances) || input.balances.length > 3600) throw new HttpError(400, '残高履歴の件数を確認してください。');
    const dates = new Set();
    row.balances = input.balances.map(balance => {
      const asOf = balanceDate(balance?.date);
      if (dates.has(asOf)) throw new HttpError(400, '同じ基準日の残高が重複しています。');
      dates.add(asOf);
      return { date: asOf, items: accountInput({ ...row, items: balance.items }).items };
    }).sort((a,b) => a.date.localeCompare(b.date));
    if (row.balances.length) row.items = structuredClone(row.balances.at(-1).items);
  }
  return row;
}
function balanceDate(value) {
  const asOf = date(value);
  if (asOf < `${ASSET_START_MONTH}-30`) throw new HttpError(400, '資産残高の基準日は2022年6月30日以降を指定してください。');
  if (asOf > jstDate()) throw new HttpError(400, '残高の基準日は今日以前を指定してください。');
  return asOf;
}

// Dated balances are the source of truth. Monthly values are projections, never editable records.
export function assetHistory(data, today = jstDate()) {
  const legacy = [...new Map([...data.historical.map(s=>({...s,historical:true})), ...data.snapshots.map(s=>({...s,historical:false}))].map(s=>[s.month,s])).values()];
  const result = new Map(legacy.map(s=>[s.month,s]));
  const dates = data.accounts.flatMap(a=>(a.balances || []).map(b=>b.date)).sort();
  if (!dates.length) return legacy.sort((a,b)=>a.month.localeCompare(b.month));
  const first = dates[0].slice(0,7), last = today.slice(0,7), cursors = new Map();
  for (let month = first; month <= last;) {
    const end = monthEnd(month), cutoff = end < today ? end : today;
    const accounts = [], missing = [];
    for (const account of data.accounts) {
      const balances = account.balances || [];
      let index = cursors.get(account.id) ?? -1;
      while (index+1 < balances.length && balances[index+1].date <= cutoff) index++;
      cursors.set(account.id,index);
      const selected = balances[index];
      // Legacy archived, undated accounts keep their former projection behavior.
      // New saves always supply a date and clear this compatibility flag.
      if (!selected) { if (!balances.length && !account.archived) missing.push(account.id); continue; }
      const value = selected.items.reduce((sum,item)=>sum+item.amount,0);
      if (!Number.isSafeInteger(value)) throw new HttpError(400, '合計金額が大きすぎます。');
      accounts.push({id:account.historyId || account.id,name:account.name,amount:value,asOf:selected.date});
    }
    // Keep imported months through September 2026. From October onward, dated
    // account balances take priority, including corrections and later imports.
    // Only the projection changes; stored imports remain available in backups.
    if ((!result.has(month) || month >= ACCOUNT_ASSET_PRIORITY_MONTH) && accounts.length) {
      const total = accounts.reduce((sum,a)=>sum+a.amount,0);
      if (!Number.isSafeInteger(total)) throw new HttpError(400, '合計金額が大きすぎます。');
      result.set(month,{id:month,month,date:end,accounts,total:missing.length?null:total,missing,derived:true,provisional:end>today});
    }
    month = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),1)).toISOString().slice(0,7);
  }
  return [...result.values()].sort((a,b)=>a.month.localeCompare(b.month));
}
export function transactionInput(input, data, categories) {
  if (!['income', 'expense', 'transfer'].includes(input?.type)) throw new HttpError(400, '収支の種類を確認してください。');
  for (const field of ['accountId', 'toAccountId']) if (input[field] && !data.accounts.some(a => a.id === input[field])) throw new HttpError(400, '口座を確認してください。');
  if (input.type === 'transfer' && (!input.accountId || !input.toAccountId || input.accountId === input.toAccountId)) throw new HttpError(400, '振替元と振替先には異なる口座を選んでください。');
  const category = categories ? categories.get(input.categoryId) : data.categories.find(c=>c.id===input.categoryId);
  if (input.type !== 'transfer' && (!category || category.level || category.type !== input.type)) throw new HttpError(400, '分類を確認してください。');
  if (input.registrationOrder !== undefined && (!Number.isSafeInteger(input.registrationOrder) || input.registrationOrder < 0)) throw new HttpError(400, '明細の登録順を確認してください。');
  return { id: uuid(input.id), date: date(input.date), type: input.type, amount: amount(input.amount), description: text(input.description || '', 300, '内容', false),
    notes: text(input.notes || '', 1000, 'メモ', false), categoryId: input.type === 'transfer' ? null : category.id,
    accountId: input.accountId || null, toAccountId: input.type === 'transfer' ? input.toAccountId : null, included: input.included !== false,
    ...(input.registrationOrder === undefined ? {} : {registrationOrder: input.registrationOrder}) };
}
export function snapshotInput(input, historical = false) {
  const end = monthEnd(input?.month);
  if (input.month < ASSET_START_MONTH) throw new HttpError(400, '資産推移は2022年6月末以降の記録を指定してください。');
  const sourceAsOf = historical && input.sourceAsOf ? balanceDate(input.sourceAsOf) : null;
  if (sourceAsOf && sourceAsOf.slice(0,7) !== input.month) throw new HttpError(400, '取得日と対象月を確認してください。');
  if (end > jstDate() && !sourceAsOf) throw new HttpError(400, '月末を迎えた月を選んでください。');
  if (!Array.isArray(input.accounts) || input.accounts.length > 200) throw new HttpError(400, '月末残高を確認してください。');
  const seen = new Set();
  const accounts = input.accounts.map(a => { const id = text(a?.id, 100, '口座ID'); if (seen.has(id)) throw new HttpError(400, '口座が重複しています。'); seen.add(id);
    return { id, name: text(a.name, 80, '口座名'), amount: amount(a.amount, true) }; });
  const total = accounts.reduce((sum, a) => sum + a.amount, 0);
  if (!Number.isSafeInteger(total)) throw new HttpError(400, '合計金額が大きすぎます。');
  return { id: input.month, month: input.month, date: end, accounts, total,
    ...(historical ? { source: 'moneyforward', notes: text(input.notes || '', 500, '記録メモ', false), ...(sourceAsOf ? {sourceAsOf} : {}) } : {}) };
}
export function mutateData(data, operation, value) {
  // Retain unchanged record identities so persistence can reuse their JSON.
  const next = Object.fromEntries(Object.entries(data).map(([kind,rows])=>[kind,[...rows]]));
  const upsert = (list, row) => { const index = list.findIndex(r => r.id === row.id); if (index < 0) list.push(row); else list[index] = row; };
  if (operation === 'transaction.save') {
    if (!['income','expense'].includes(value?.type)) throw new HttpError(400,'収入または支出を選んでください。');
    const catalog = categoryCatalog(next);
    const categoryId = catalog.resolve(value.categoryId)?.minor.id;
    const existing = next.transactions.find(t=>t.id===value?.id);
    // Zero represents unknown legacy order. Keep its former ID order before new registrations.
    // Assign on the server; the revision CAS makes simultaneous registrations atomic.
    const registrationOrder = existing ? existing.registrationOrder ?? 0 : next.transactions.reduce((max,t)=>Math.max(max,t.registrationOrder ?? 0),0)+1;
    const parsed=transactionInput({...value,categoryId,registrationOrder},next);
    if (!existing || existing.categoryId!==categoryId) {
      if (!isModern(next.categories)) for (const row of catalog.majors) upsert(next.categories,row);
      saveUsage(next.categories,catalog,existing?.categoryId,upsert);
      saveUsage(next.categories,catalog,categoryId,upsert);
    }
    upsert(next.transactions, {...parsed,accountId:null,toAccountId:null,included:true});
  }
  else if (operation === 'transaction.delete') {
    const id = uuid(value?.id), existing = next.transactions.find(row=>row.id===id);
    if (existing?.categoryId) {
      const catalog = categoryCatalog(next);
      if (!isModern(next.categories)) for (const row of catalog.majors) upsert(next.categories,row);
      saveUsage(next.categories,catalog,existing.categoryId,upsert);
    }
    next.transactions = next.transactions.filter(row=>row.id!==id);
  }
  else if (operation === 'account.archive') {
    const existing = next.accounts.find(account => account.id === DEPRECIATION_ACCOUNT_ID && account.id === value?.id);
    if (!existing || typeof value.listArchived !== 'boolean') throw new HttpError(400, 'アーカイブする口座を確認してください。');
    upsert(next.accounts, { ...existing, listArchived: value.listArchived });
  }
  else if (operation === 'account.save') {
    const existing = next.accounts.find(a=>a.id===value?.id);
    if (value?.historyId && value.historyId !== existing?.historyId) throw new HttpError(400, '口座の対応付け機能は利用できません。');
    // Keep any legacy backup metadata intact; new account links are no longer accepted.
    const row = accountInput({ ...value, archived: false, historyId: existing?.historyId,
      balances: existing?.balances || [], listArchived: existing?.listArchived });
    const asOf = balanceDate(value?.asOf);
    const submitted = accountInput({ ...value, balances: undefined }).items;
    const balances = row.balances.filter(b=>b.date!==asOf);
    balances.push({date:asOf,items:submitted});
    row.balances = balances.sort((a,b)=>a.date.localeCompare(b.date));
    if (row.balances.length > 3600) throw new HttpError(400, '残高履歴の件数が上限に達しました。');
    row.items = structuredClone(row.balances.at(-1).items);
    if (!next.accounts.some(a => a.id === row.id) && next.accounts.length >= 200) throw new HttpError(400, '口座数の上限に達しました。');
    upsert(next.accounts, row);
  } else if (['snapshot.save','snapshot.delete','historical.save','historical.delete'].includes(operation)) throw new HttpError(400, '資産推移は自動集計です。口座画面から基準日と残高を入力してください。');
  else if (['category.save','category.delete','category.reorder'].includes(operation)) {
    mutateCategory(next,operation,value,upsert);
  } else throw new HttpError(400, '操作を確認してください。');
  if (next.transactions.length > 20000 || next.categories.length > MAX_CATEGORY_ROWS) throw new HttpError(400, '登録件数の上限に達しました。');
  if (isModern(next.categories)) next.categories.sort(compareCategoryId);
  return next;
}
export function records(data) { return Object.entries(data).flatMap(([kind, rows]) => rows.map(row => ({ kind, id: row.id, payload: JSON.stringify(row) }))); }
export function dataFromRecords(rows) {
  const data = { accounts: [], transactions: [], snapshots: [], historical: [], categories: [] };
  for (const row of rows) if (Object.hasOwn(data, row.kind)) data[row.kind].push(JSON.parse(row.payload));
  data.categories=isModern(data.categories) ? data.categories.sort(compareCategoryId) : orderedCategories(data.categories);
  return data;
}
export function backup(data) { return { format: 'troom-household', version: 2, exportedAt: new Date().toISOString(), data }; }

function readCategories(rows) {
  if (rows.length>MAX_CATEGORY_ROWS) throw categoryError();
  const modern = isModern(rows), byId = new Map();
  for (const row of rows) {
    if (!row || typeof row.id!=='string' || byId.has(row.id)) throw categoryError();
    let parsed;
    if (row.level==='order') {
      if (typeof row.scope!=='string' || row.id!==orderId(row.scope) || !Array.isArray(row.ids) || row.ids.length>CATEGORY_LIMIT || new Set(row.ids).size!==row.ids.length) throw categoryError();
      parsed = {id:row.id,level:row.level,scope:row.scope,ids:[...row.ids]};
    } else if (row.level==='major' || row.parentId) {
      const major = row.level==='major';
      if (!categoryTypes.includes(row.type) || !Object.hasOwn(usageRank,row.usage) ||
        (major ? standardMinors.has(row.id) : row.level || presetMajorIds.has(row.id) || row.id===uncategorizedId)) throw categoryError();
      const preset = major ? defaultMajors.find(category=>category.id===row.id) : standardMinors.get(row.id);
      if (preset && row.type!==preset.type) throw categoryError();
      if (!preset) uuid(row.id);
      const name = text(row.name,major ? 50 : 60,major ? '大項目' : '中項目');
      parsed = major ? {id:row.id,level:'major',name,type:row.type,usage:row.usage} :
        {id:row.id,parentId:row.parentId,name,type:row.type,usage:row.usage};
    } else {
      const standard = standardMinors.get(row.id);
      if (row.level || !Object.hasOwn(definitions,row.parent) || (standard && ['parent','name','type','builtin'].some(key=>row[key]!==standard[key]))) throw categoryError();
      if (!standard) uuid(row.id);
      parsed = standard ?? {id:row.id,parent:row.parent,name:text(row.name,60,'中項目'),type:row.parent==='収入'?'income':'expense',builtin:false};
    }
    byId.set(row.id,parsed);
  }
  if (modern ? !byId.has(uncategorizedId) : [...standardMinors.keys()].some(id=>!byId.has(id))) throw categoryError();
  const values = [...byId.values()];
  const catalog = categoryCatalog({categories:values,transactions:[]});
  const minorCount = values.filter(row=>!row.level).length;
  if (catalog.majors.length>CATEGORY_LIMIT || minorCount>CATEGORY_LIMIT) throw categoryError();
  for (const category of catalog.minorById.values()) {
    if (catalog.majorById.get(category.parentId)?.type!==category.type) throw categoryError();
  }
  const scopes = [...categoryTypes,...catalog.majorById.keys()];
  for (const scope of scopes) {
    const siblings = categoryChildren(catalog,scope);
    if (new Set(siblings.map(row=>row.name)).size!==siblings.length) throw new HttpError(400,'同じ分類が登録されています。');
  }
  const knownScopes = new Set(scopes);
  for (const row of values.filter(row=>row.level==='order')) {
    if (!knownScopes.has(row.scope)) throw categoryError();
    const siblings = new Set(categoryChildren(catalog,row.scope).map(category=>category.id));
    if (row.ids.some(id=>!siblings.has(id))) throw categoryError();
  }
  return values;
}

export function protectRestoredCategories(restored,current) {
  const before = categoryCatalog(current), after = categoryCatalog(restored);
  const rows = new Map(restored.categories.map(row=>[row.id,row]));
  let changed = false;
  const preserve = (previous,record) => {
    if (previous.usage!=='used' || record?.usage==='used') return;
    const row = record ?? previous;
    rows.set(row.id,row.level==='major' ? {...row,usage:previous.usage} :
      {id:row.id,parentId:row.parentId,name:row.name,type:row.type,usage:previous.usage});
    changed = true;
  };
  for (const major of before.majors) preserve(major,after.majorById.get(major.id));
  for (const minor of before.minorById.values()) preserve(minor,after.minorById.get(minor.id));
  if (!changed) return restored;
  if (!isModern(restored.categories)) {
    for (const row of after.majors) if (!rows.has(row.id)) rows.set(row.id,row);
  }
  try {
    return {...restored,categories:readCategories([...rows.values()])};
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    throw new HttpError(400,'復元する分類と、保持が必要な現在の分類が重複するか、分類の上限を超えています。データは切り替えていません。');
  }
}

export function restoreInput(input) {
  if (input?.format !== 'troom-household' || ![1,2].includes(input.version) || !input.data || typeof input.data !== 'object') throw new HttpError(400, '家計簿のバックアップファイルを選んでください。');
  const raw = input.data, data = { accounts: [], transactions: [], snapshots: [], historical: [], categories: [] };
  const limits = { accounts: 200, transactions: 20000, snapshots: 3600, historical: 3600, categories: MAX_CATEGORY_ROWS };
  for (const [key, max] of Object.entries(limits)) if (!Array.isArray(raw[key]) || raw[key].length > max) throw new HttpError(400, 'バックアップの形式・件数を確認してください。');
  data.categories = readCategories(raw.categories);
  const seen = new Set();
  const categories = new Map(data.categories.map(row=>[row.id,row]));
  for (const key of ['accounts', 'transactions', 'snapshots', 'historical']) {
    seen.clear();
    for (const row of raw[key]) {
      if (seen.has(row?.id)) throw new HttpError(400, '記録IDが重複しています。'); seen.add(row?.id);
      const parsed = key === 'accounts' ? accountInput(row) : key === 'transactions' ? transactionInput(row, data, categories) : snapshotInput(row, key === 'historical');
      if (parsed.id !== row.id) throw new HttpError(400, '記録IDを確認してください。');
      data[key].push(parsed);
    }
  }
  // An older unclassified entry needs the visible category that represents it.
  if (!categories.has(otherId) && data.transactions.some(row=>isLegacyUnclassified(categories.get(row.categoryId)))) throw categoryError();
  const registrationOrders = new Set();
  for (const t of data.transactions) if (t.registrationOrder > 0) {
    if (registrationOrders.has(t.registrationOrder)) throw new HttpError(400, '明細の登録順が重複しています。');
    registrationOrders.add(t.registrationOrder);
  }
  const links = new Set();
  for (const account of data.accounts) if (account.historyId) {
    if (links.has(account.historyId) || ![...data.historical,...data.snapshots].some(s=>s.accounts.some(a=>a.id===account.historyId))) throw new HttpError(400, '過去チャートの対応付けを確認してください。');
    links.add(account.historyId);
  }
  return data;
}
export function csv(data) {
  const catalog = categoryCatalog(data);
  const escape = value => { let s = String(value ?? ''); if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replaceAll('"', '""')}"`; };
  const rows = [['計算対象','日付','内容','金額（円）','口座','大項目','中項目','メモ','振替','振替先','ID']];
  for (const t of [...data.transactions].sort((a, b) => a.date.localeCompare(b.date) || (a.registrationOrder ?? 0)-(b.registrationOrder ?? 0) || a.id.localeCompare(b.id))) {
    const category = catalog.resolve(t.categoryId);
    rows.push([t.type==='transfer' ? 0 : 1,t.date,t.description,t.type === 'income' ? t.amount : -t.amount,data.accounts.find(a => a.id === t.accountId)?.name || '',category?.major.name || '',category?.minor.name || '',t.notes,t.type === 'transfer' ? 1 : 0,data.accounts.find(a => a.id === t.toAccountId)?.name || '',t.id]);
  }
  return '\ufeff' + rows.map(row => row.map(escape).join(',')).join('\r\n');
}
