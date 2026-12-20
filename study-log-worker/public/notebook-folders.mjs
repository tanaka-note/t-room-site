

  const subjects = {
    labor_standards: [
      ['principles', '総則・適用・定義'],
      ['contracts', '労働契約・解雇'],
      ['pay', '賃金', [
        ['payment', '賃金の支払'], ['average', '平均賃金・休業手当']
      ]],
      ['hours', '労働時間・休憩・休日', [
        ['breaks', '労働時間・休憩'], ['holidays', '休日・振替'], ['working-systems', '変形・フレックス'], ['overtime', '時間外・36協定'], ['premium-pay', '割増賃金'], ['deemed', 'みなし労働・適用除外']
      ]],
      ['leave', '年次有給休暇'],
      ['protection', '年少者・妊産婦等'],
      ['work-rules', '就業規則'],
      ['compensation', '災害補償'],
      ['other', '安全衛生・監督・その他', [
        ['training', '安全衛生・技能者養成'], ['inspection', '寄宿舎・監督・罰則']
      ]]
    ],
    safety: [
      ['safety-management', '安全衛生管理体制'], ['hazards', '危険・健康障害の防止'],
      ['equipment', '機械・有害物の規制'], ['education', '安全衛生教育・就業制限'],
      ['health', '健康診断・健康の保持増進'], ['inspection', '監督・改善措置']
    ],
    accident: [
      ['application', '適用・対象'], ['accident-types', '業務災害・通勤災害'],
      ['benefits', '療養・休業・傷病給付'], ['survivors', '障害・遺族・介護等の給付'],
      ['special', '特別加入'], ['support', '社会復帰促進等事業・手続']
    ],
    employment: [
      ['insured', '適用・被保険者'], ['basic', '求職者給付・基本手当'],
      ['employment', '就職促進給付'], ['training', '教育訓練給付'],
      ['continued', '雇用継続・育児休業等の給付'], ['projects', '雇用保険二事業・手続']
    ],
    contributions: [
      ['relationship', '保険関係の成立・消滅'], ['estimate', '概算保険料・延納'],
      ['final', '確定保険料・年度更新'], ['merit', 'メリット制'], ['office', '労働保険事務組合・徴収手続']
    ],
    labor_general: [
      ['management', '労務管理'], ['statistics', '労働経済・白書・統計'],
      ['contract-law', '労働契約法・最低賃金法'], ['equality', '雇用機会均等・育児介護休業'],
      ['dispatch', '労働者派遣・職業安定'], ['other-laws', 'その他の労働関係法令']
    ],
    health: [
      ['system', '保険者・適用'], ['eligibility', '被保険者・被扶養者'],
      ['remuneration', '標準報酬・保険料'], ['medical', '療養の給付・高額療養費'],
      ['cash', '傷病手当金・出産等の給付'], ['continued', '任意継続・日雇特例'], ['procedures', '届出・不服申立て']
    ],
    pension_national: [
      ['insured', '被保険者・加入期間'], ['contributions', '保険料・免除・猶予'],
      ['old-age', '老齢基礎年金'], ['disability', '障害基礎年金'], ['survivors', '遺族基礎年金・死亡一時金'],
      ['common', '給付通則・支給調整'], ['additional', '付加年金・国民年金基金・手続']
    ],
    pension_employee: [
      ['eligibility', '適用事業所・被保険者'], ['contributions', '標準報酬・保険料'],
      ['old-age', '老齢厚生年金・在職老齢年金'], ['disability', '障害厚生年金'],
      ['survivors', '遺族厚生年金'], ['common', '給付通則・支給調整'], ['division', '離婚時の年金分割・手続']
    ],
    social_general: [
      ['society', '社会保障の動向・統計'], ['medical', '国民健康保険・高齢者医療'],
      ['care', '介護保険法'], ['retirement', '企業年金・確定拠出年金'],
      ['others', '社会保険労務士法・その他の法令']
    ]
  };
export const LEGACY_FOLDER = 'legacy';

function makeFolders(subject, branches, parent = null) {
  return branches.flatMap(([key, name, children = []]) => {
    const id = subject + '/' + key;
    return [{ id, subject, parent, name }, ...makeFolders(subject, children, id)];
  });
}

export const FOLDERS = Object.freeze(Object.entries(subjects)
  .flatMap(([subject, branches]) => makeFolders(subject, branches)).map(Object.freeze));
export const folderFor = (id, subject) => FOLDERS.find(folder => folder.id === id && folder.subject === subject);