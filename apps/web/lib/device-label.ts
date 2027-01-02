/** «Chrome, Windows» — чтобы человек узнал своё устройство в списке. */
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/YaBrowser\//, 'Яндекс Браузер'],
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/(Firefox|FxiOS)\//, 'Firefox'],
  [/(Chrome|CriOS)\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X/, 'Mac'],
  [/Linux/, 'Linux'],
];

export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? '';
  const pick = (list: ReadonlyArray<[RegExp, string]>) => list.find(([re]) => re.test(ua))?.[1];
  return [pick(BROWSERS), pick(SYSTEMS)].filter(Boolean).join(', ') || 'Неизвестное устройство';
}
