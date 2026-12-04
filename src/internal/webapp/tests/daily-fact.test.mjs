import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {dailyFact} from '../static/daily-fact.mjs';
import {LANGUAGES} from '../static/ui-language.mjs';

const facts = JSON.parse(readFileSync(new URL('../../../../dataset/daily-facts.json', import.meta.url), 'utf8'));

test('facts rotate by local calendar day and stay readable in every UI language', () => {
  const descriptionsSeen = new Set();
  assert.ok(facts.length > 0);
  for (let day = 1; day <= facts.length; day++) {
    const start = new Date(2026, 2, day);
    const end = new Date(2026, 2, day, 23, 59, 59);
    const korean = dailyFact(facts, 'ko', start);
    const descriptions = new Set();
    descriptionsSeen.add(korean.description);
    for (const lang of LANGUAGES) {
      const fact = dailyFact(facts, lang, start);
      assert.ok(fact.heading?.trim(), lang);
      assert.ok(fact.description?.trim(), lang);
      assert.equal(fact.word, korean.word);
      assert.equal(fact.hanja, korean.hanja);
      assert.deepEqual(dailyFact(facts, lang, end), fact);
      descriptions.add(fact.description);
    }
    assert.equal(descriptions.size, LANGUAGES.length);
  }
  assert.equal(descriptionsSeen.size, facts.length);
  assert.deepEqual(dailyFact(facts, 'en', new Date(2026, 2, 1)), dailyFact(facts, 'en', new Date(2026, 2, 1 + facts.length)));
  assert.equal(dailyFact([], 'ko'), null);
});
