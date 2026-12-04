import {initialLanguage, normalizeLanguage} from './ui-language.mjs';

const headings = {
  ko: '오늘의 한자 상식', en: 'Hanja fact of the day', ru: 'Ханча дня',
  uz: 'Bugungi hanja haqida', ky: 'Бүгүнкү ханча', zh: '每日汉字趣闻',
  ja: '今日の漢字豆知識', es: 'Curiosidad del día sobre los hanja', vi: 'Chuyện chữ Hán hôm nay',
  ne: 'आजको हान्जा रोचक तथ्य', mn: 'Өнөөдрийн ханзны сонин', th: 'เกร็ดฮันจาประจำวัน',
};

export function dailyFact(facts, language, date = new Date()) {
  if (!facts.length) return null;
  // Count local calendar days across time zones and daylight-saving changes.
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const fact = facts[((day % facts.length) + facts.length) % facts.length];
  const lang = normalizeLanguage(language);
  return {heading: headings[lang], word: fact.word, hanja: fact.hanja, description: fact.description[lang]};
}

if (typeof customElements !== 'undefined') {
  const facts = JSON.parse(document.getElementById('daily-facts')?.textContent ?? '[]') ?? [];
  customElements.define('han-daily-fact', class extends HTMLElement {
    static observedAttributes = ['lang'];

    connectedCallback() {
      if (this.lang) this.render();
      else this.lang = initialLanguage();
    }

    attributeChangedCallback() {
      if (this.isConnected) this.render();
    }

    disconnectedCallback() {
      clearTimeout(this.midnightTimer);
    }

    render() {
      const now = new Date();
      const fact = dailyFact(facts, this.lang, now);
      if (!fact) return;
      const {heading, word, hanja, description} = fact;
      const topic = document.createElement('div');
      const label = document.createElement('small');
      const term = document.createElement('strong');
      const note = document.createElement('p');
      label.textContent = heading;
      term.lang = 'ko';
      term.textContent = `${word} (${hanja})`;
      note.textContent = description;
      topic.append(label, term);
      this.setAttribute('role', 'note');
      this.replaceChildren(topic, note);

      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      clearTimeout(this.midnightTimer);
      this.midnightTimer = setTimeout(() => this.render(), midnight - now);
    }
  });
}
