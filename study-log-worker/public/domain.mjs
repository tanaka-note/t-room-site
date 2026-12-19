export const SUBJECTS = Object.freeze({
  labor_standards: '労働基準法',
  safety: '労働安全衛生法',
  accident: '労働者災害補償保険法',
  employment: '雇用保険法',
  contributions: '労働保険徴収法',
  labor_general: '労働に関する一般常識',
  health: '健康保険法',
  pension_national: '国民年金法',
  pension_employee: '厚生年金保険法',
  social_general: '社会保険に関する一般常識'
});

const dateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function japanToday(now = new Date()) {
  return dateFormat.format(now);
}

export function currentPeriods(today) {
  const monday = new Date(today + 'T00:00:00Z');
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return { week: monday.toISOString().slice(0, 10), month: today.slice(0, 7) + '-01' };
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^(?:19|20|21)\d\d-\d\d-\d\d$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(+parsed) && parsed.toISOString().startsWith(value + 'T');
}

export function searchText(value) {
  return value.normalize('NFKC').toLowerCase();
}

export function durationLabel(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours ? `${hours}時間${remainder ? remainder + '分' : ''}` : `${remainder}分`;
}
