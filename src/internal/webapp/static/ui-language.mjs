const languageNames = {
  ko: {native:'한국어', english:'Korean'},
  en: {native:'English', english:'English'},
  ru: {native:'Русский', english:'Russian'},
  uz: {native:'Oʻzbekcha', english:'Uzbek'},
  ky: {native:'Кыргызча', english:'Kyrgyz'},
  zh: {native:'简体中文', english:'Chinese'},
  ja: {native:'日本語', english:'Japanese'},
  es: {native:'Español', english:'Spanish'},
  ne: {native:'नेपाली', english:'Nepali'},
  mn: {native:'Монгол хэл', english:'Mongolian'},
  th: {native:'ไทย', english:'Thai'},
  vi: {native:'Tiếng Việt', english:'Vietnamese'},
};
export const LANGUAGES = Object.keys(languageNames);
export const normalizeLanguage = value => LANGUAGES.includes(value) ? value : 'ko';

export function initialLanguage() {
  const query = new URLSearchParams(location.search).get('lang');
  if (query) return normalizeLanguage(query);
  try {
    return normalizeLanguage(JSON.parse(localStorage.getItem('han-graph.language')));
  } catch {
    return 'ko';
  }
}

export function languageLabel(language) {
  const {native,english}=languageNames[language];
  return `${native}(${english})`;
}
export function orderedLanguages(browserLanguages) {
  const preferred=browserLanguages.map(tag=>tag.toLowerCase().split('-')[0]).find(lang=>LANGUAGES.includes(lang));
  const first=[...new Set([preferred,'ko','en'].filter(Boolean))];
  const remaining=LANGUAGES.filter(lang=>!first.includes(lang));
  return first.concat(remaining.sort((a,b)=>languageNames[a].english.localeCompare(languageNames[b].english,'en')));
}
