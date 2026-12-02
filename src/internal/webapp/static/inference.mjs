import {shuffle} from './learning.mjs';
import {localized} from './localization.mjs';

export function inferenceTotals(attempts) {
  const primary = attempts.filter(a => !a.transfer);
  const transfer = attempts.filter(a => a.transfer);
  return [
    [primary.filter(a => a.target === a.selected).length, primary.length],
    [transfer.filter(a => a.target === a.selected && !a.hinted).length, transfer.length],
  ];
}

export function inferenceStats(attempts, t, lang) {
  const number = new Intl.NumberFormat(lang);
  const names = ['inferPrimaryScore', 'inferTransferScore'];
  const rows = inferenceTotals(attempts).map(([correct,total], i) => {
    const rate = total ? new Intl.NumberFormat(lang,{style:'percent',maximumFractionDigits:0}).format(correct/total) : '—';
    return `<div><dt>${t(names[i])}</dt><dd>${rate} <small>(${number.format(correct)} / ${number.format(total)})</small></dd></div>`;
  });
  return `<section class="inference-stats"><h2>${t('inference')} · ${t('inferRecord')}</h2><dl>${rows.join('')}</dl></section>`;
}

const examSize = 10;

export function sampleInferenceExam(catalog, random = Math.random) {
  if (catalog.length < examSize) return [];
  const pairs = [];
  for (let i = 0; i + 1 < catalog.length; i += 2) pairs.push(catalog.slice(i, i + 2));
  return shuffle(pairs, random).slice(0, examSize / 2).flat();
}

function validDraft(draft, catalog) {
  if (!draft || typeof draft.id !== 'string' || !/^[a-f0-9]{32}$/.test(draft.id) ||
      !Number.isInteger(draft.index) || draft.index < 0 || draft.index > examSize ||
      !Array.isArray(draft.items) || draft.items.length !== examSize) return false;
  const seen = new Set();
  return draft.items.every((item, i) => {
    const pos = catalog.indexOf(item?.target);
    if (pos < 0 || seen.has(pos) || pos % 2 !== i % 2 ||
        (i % 2 && catalog[pos-1] !== draft.items[i-1].target)) return false;
    seen.add(pos);
    return Array.isArray(item.choices) && Array.isArray(item.opened) &&
      typeof item.selected === 'string' && (i >= draft.index || Boolean(item.selected)) &&
      (i <= draft.index || !item.selected);
  });
}

export function createInferenceView({main, getJSON, getAttempts, saveAttempt, saveRound, t, lang, esc, owner, loadError, pageHeading}) {
  let round = null, catalog = [], questions = [], generation = 0;
  let pending = null, failed = false, redraw;
  const draftKey = () => 'han-graph.inference.exam.v1.' + owner();
  const meaning = word => esc(localized(word,'meaning',lang()));
  const choices = q => [q.target.word, ...q.foils];
  const historyLink = () => owner() === 'guest' ? '' : `<a class="text-button" href="#account?view=history">${t('historyTitle')}</a>`;

  function remember() {
    try { sessionStorage.setItem(draftKey(), JSON.stringify(round)); } catch { /* In-memory exam remains available. */ }
  }
  function resetOwner() {
    try { sessionStorage.removeItem(draftKey()); } catch { /* Storage may be disabled. */ }
    generation++;
    round = null; questions = []; pending = null; failed = false; redraw = undefined;
  }
  function newExam() {
    const items = sampleInferenceExam(catalog).map(target => ({
      target, choices:[], selected:'', opened:[], showing:false, hinted:false, saved:false,
    }));
    if (!items.length) return;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('');
    round = {id, index:0, items, saved:false};
    failed = false;
    remember();
  }
  function marked(word,glyph) {
    const characters = [...word.hanja];
    return [...word.word].map((syllable,i) => characters[i]===glyph ? `<mark>${esc(syllable)}</mark>` : esc(syllable)).join('');
  }
  function branchView(branch,i,item) {
    const glyph = branch.reading.hanja, expanded = item.opened.includes(i);
    const clues = branch.clues.map(word => `<details class="inference-clue"><summary><span lang="ko">${marked(word,glyph)}</span> <small lang="ko">${esc(word.hanja)}</small></summary><p>${meaning(word)}</p></details>`).join('');
    return `<div class="inference-branch"><button type="button" data-branch="${i}" aria-expanded="${expanded}" aria-controls="infer-clues-${i}"><strong lang="ko">${esc(branch.reading.sound_ko)}</strong> <span lang="ko">${esc(glyph)}</span><span aria-hidden="true"> ${expanded?'−':'+'}</span></button><div id="infer-clues-${i}" class="inference-leaves" ${expanded?'':'hidden'}>${clues}</div></div>`;
  }
  function resultRow(q,item) {
    const word = q.target.word, correct = item.selected === item.target;
    const selected = choices(q).find(w=>w.hanja===item.selected);
    const parts = q.branches.map(({reading,clues})=>{
      const source = clues.find(w=>w.hanja===q.from) ?? clues[0];
      return `<li><span lang="ko">${marked(source,reading.hanja)}</span> → <b lang="ko">${esc(reading.hanja)} · ${esc(reading.sound_ko)}</b> · ${esc(localized(reading,'meaning',lang()).join(', '))}</li>`;
    }).join('');
    const hint = localized(word,'semantic_hint',lang());
    const translation = lang()==='ko' ? '' : q.target['example_'+lang()];
    return `<li><details><summary><strong lang="ko">${esc(word.word)} · ${esc(word.hanja)}</strong> · ${t(correct?'correct':'incorrect')}</summary>
      <p>${t('yourChoice')} · ${meaning(selected)}</p>${correct?'':`<p>${t('answer')} · ${meaning(word)}</p>`}
      <p>${t(item.hinted?'inferHinted':'inferUnhinted')}</p><h3>${t('inferLinks')}</h3><ul>${parts}</ul>${hint?`<p>${esc(hint)}</p>`:''}
      <h3>${t('example')}</h3><p lang="ko">${esc(q.target.example)}</p>${translation?`<p>${esc(translation)}</p>`:''}
      <a href="#explore?${new URLSearchParams({word:word.word,hanja:word.hanja})}">${t('openWord')} ↗</a></details></li>`;
  }
  function draw() {
    const el = main(), num = new Intl.NumberFormat(lang());
    const btn = (action,label,disabled=false) => `<button type="button" class="primary-button" data-infer="${action}" ${disabled?'disabled':''}>${t(label)}</button>`;
    const retry = `<p role="alert">${t('inferSaveError')}</p>${btn('retry','retry')}`;
    if (!round) {
      const available = catalog.length >= examSize;
      const count = available ? t('inferExamSet').replace('{pool}',num.format(catalog.length))
        : catalog.length ? `${num.format(catalog.length)} / ${num.format(examSize)} · ${t('questions')}` : t('inferEmpty');
      el.innerHTML = `${pageHeading('inference')}<div class="inference-overview"><section class="inference-card"><p>${esc(count)}</p>
        ${available?`<p>${t('examFeedback')}</p>`:''}<div class="inference-actions">${btn('start','examStart',!available)}${historyLink()}</div></section>${inferenceStats(getAttempts(),t,lang())}</div>`;
      return;
    }
    if (round.index === examSize) {
      const correct = round.items.filter(item=>item.selected===item.target).length;
      const status = owner()==='guest'?'':`<p role="status">${t(round.saved?'historySaved':failed?'historyFailed':'accountWorking')}</p>`;
      el.innerHTML = `${pageHeading('inference')}<section class="inference-card"><h2 tabindex="-1" id="infer-result">${t('examResults')}</h2>
        <div class="result-number">${num.format(correct)}<small> / ${num.format(examSize)}</small></div>${status}
        <div class="inference-actions">${failed?btn('retry','retry'):''}${btn('start','examStart',!round.saved)}${historyLink()}</div>
        <ol class="exam-answers">${questions.map((q,i)=>resultRow(q,round.items[i])).join('')}</ol></section>${inferenceStats(getAttempts(),t,lang())}`;
      return;
    }
    const item = round.items[round.index], q = questions[round.index], word = q.target.word;
    const previous = q.from && questions[round.index-1].target.word.word;
    const options = item.choices.map((key,i)=>{
      const selected = item.selected === key;
      const option = choices(q).find(w=>w.hanja===key);
      return `<button type="button" data-choice="${i}" ${item.selected?'disabled':''} class="${selected?'chosen':''}"><span>${meaning(option)}</span>${selected?`<small>${t('yourChoice')}</small>`:''}</button>`;
    }).join('');
    el.innerHTML = `${pageHeading('inference',`<span class="page-count">${num.format(round.index+1)} / ${num.format(examSize)}</span>`)}<section class="inference-card">
      <div class="inference-exercise"><div class="inference-instruction"><h2>${t(q.from?'inferTransfer':'inferFirst')}</h2><p>${q.from?t('inferApply').replace('{word}',esc(previous)):t('inferIntro')}</p></div>
      <div class="inference-map"><div class="inference-root" lang="ko"><strong>${esc(word.word)}</strong><span>${esc(word.hanja)}</span></div>
      <div class="inference-branches">${q.branches.map((branch,i)=>branchView(branch,i,item)).join('')}</div></div>
      <div class="inference-answer">${item.showing?`<h2 id="infer-ask" tabindex="-1">${t('inferAsk')}</h2><div class="inference-choices">${options}</div>`:''}
      <div class="inference-actions">${item.showing?'':btn('choose','inferChoose')}
        ${item.selected?(failed?retry:btn('next',round.index===examSize-1?'finish':'next',!item.saved || (round.index===examSize-1 && !round.saved))):''}</div></div></div></section>`;
  }

  // Both writes are idempotent. Keep the locked answer and round ID across retries.
  function persist() {
    if (pending || !round) return pending;
    const current = round, learner = owner(), index = Math.min(current.index,examSize-1);
    const item = current.items[index], q = questions[index];
    if (!item.selected || (item.saved && (current.index < examSize-1 || current.saved))) return;
    failed = false;
    pending = Promise.resolve().then(async () => {
      try {
        if (!item.saved) {
          await saveAttempt({target:item.target,selected:item.selected,hinted:item.hinted,transfer:Boolean(q.from)},learner);
          if (current !== round) return;
          item.saved = true; remember();
        }
        if (index===examSize-1 && !current.saved) {
          if (learner!=='guest') {
            const answers=current.items.map(({target,selected,hinted})=>({target,selected,hinted}));
            await saveRound({id:current.id,answers},learner);
          }
          if (current === round) { current.saved = true; remember(); }
        }
      } catch { if (current===round) failed = true; }
      finally { if (current===round) { pending=null; redraw?.(); } }
    });
    return pending;
  }
  async function show(isCurrent) {
    const stamp = ++generation, learner = owner();
    const live = () => stamp===generation && learner===owner() && isCurrent();
    redraw = undefined;
    const el=main();
    el.innerHTML=`<div class="loading-panel" role="status">${t('loading')}</div>`;
    try {
      const list=await getJSON('/api/inference') ?? [];
      if (!live()) return;
      catalog=list;
      if (!round) {
        let draft;
        try { draft=JSON.parse(sessionStorage.getItem(draftKey())); } catch { /* Start screen. */ }
        if (validDraft(draft,catalog)) round=draft;
      }
      if (round) {
        const loaded=await Promise.all(round.items.map(item=>getJSON('/api/inference?'+new URLSearchParams({target:item.target}))));
        if (!live()) return;
        questions=loaded;
        for (const [i,item] of round.items.entries()) {
          const keys=choices(questions[i]).map(w=>w.hanja);
          if (item.selected && !keys.includes(item.selected)) { round=null; break; }
          if (item.choices.length!==3 || !keys.every(k=>item.choices.includes(k))) item.choices=shuffle(keys);
        }
        remember();
      }
      redraw=()=>{if(live())draw();};
      draw();
      if (round && !failed) persist();
    } catch { if(live()) el.innerHTML=loadError(); return; }

    el.onclick = async event => {
      if (!live()) return;
      const button=event.target.closest('button');
      if (!button || button.disabled) return;
      const action=button.dataset.infer;
      if (action==='start') {
        newExam();
        await show(isCurrent);
        if (isCurrent()) el.querySelector('h1')?.focus();
        return;
      }
      if (!round) return;
      if (action==='retry') { draw(); await persist(); return; }
      const item=round.items[round.index];
      if (!item) return;
      if (button.dataset.branch!==undefined) {
        const i=Number(button.dataset.branch), expanded=!item.opened.includes(i);
        item.opened=expanded?[...item.opened,i]:item.opened.filter(k=>k!==i);
        if (!item.selected) item.hinted=true;
        remember();
        button.setAttribute('aria-expanded',String(expanded));
        button.lastElementChild.textContent=expanded?' −':' +';
        el.querySelector('#infer-clues-'+i).hidden=!expanded;
      } else if (action==='choose') {
        item.showing=true; remember(); draw(); el.querySelector('#infer-ask').focus();
      } else if (button.dataset.choice!==undefined && !item.selected) {
        item.selected=item.choices[Number(button.dataset.choice)]; remember(); draw();
        await persist();
        if (live()) el.querySelector(failed?'[data-infer="retry"]':'[data-infer="next"]')?.focus();
      } else if (action==='next' && item.saved) {
        round.index++; remember(); draw();
        (el.querySelector('#infer-result') ?? el.querySelector('h1'))?.focus();
      }
    };
  }
  return {show,resetOwner,pendingSave:()=>pending};
}
