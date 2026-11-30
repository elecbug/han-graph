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

function shuffle(values) {
  const result = [...values];
  for (let i=result.length-1; i>0; i--) {
    const j = Math.floor(Math.random()*(i+1));
    [result[i],result[j]] = [result[j],result[i]];
  }
  return result;
}

function newTurn(key) {
  return {key, opened:[], showing:false, choices:[], selected:'', saved:false};
}

export function createInferenceView({main, getJSON, getAttempts, saveAttempt, t, lang, esc, owner, loadError}) {
  let turn = null, order = [], question = null, busy = false, failed = false;
  const draftKey = () => 'han-graph.inference.draft.v1.' + owner();
  function remember() {
    try { sessionStorage.setItem(draftKey(), JSON.stringify(turn)); } catch { /* In-memory practice remains available. */ }
  }
  function resetOwner() {
    try { sessionStorage.removeItem(draftKey()); } catch { /* Storage may be disabled. */ }
    turn = null; question = null; busy = false; failed = false;
  }
  function restore() {
    let draft;
    try { draft = JSON.parse(sessionStorage.getItem(draftKey())); } catch { /* Start a new set. */ }
    if (draft && (order.includes(draft.key) || draft.key === null) && Array.isArray(draft.opened) && Array.isArray(draft.choices)) {
      return draft;
    }
    const attempted = new Set(getAttempts().map(attempt => attempt.target));
    return newTurn(order.find(key => !attempted.has(key)) ?? null);
  }
  const meaning = word => esc(localized(word,'meaning',lang()));
  function marked(word,glyph) {
    const characters = [...word.hanja];
    return [...word.word].map((syllable,i) => characters[i]===glyph ? `<mark>${esc(syllable)}</mark>` : esc(syllable)).join('');
  }
  function branchView(branch,i) {
    const glyph = branch.reading.hanja;
    const expanded = turn.opened.includes(i);
    const clues = branch.clues.map(word => `<details class="inference-clue"><summary><span lang="ko">${marked(word,glyph)}</span> <small lang="ko">${esc(word.hanja)}</small></summary><p>${meaning(word)}</p></details>`).join('');
    return `<div class="inference-branch"><button type="button" data-branch="${i}" aria-expanded="${expanded}" aria-controls="infer-clues-${i}"><strong lang="ko">${esc(branch.reading.sound_ko)}</strong> <span lang="ko">${esc(glyph)}</span><span aria-hidden="true"> ${expanded?'−':'+'}</span></button><div id="infer-clues-${i}" class="inference-leaves" ${expanded?'':'hidden'}>${clues}</div></div>`;
  }
  function feedback(word,correct) {
    const parts = question.branches.map(({reading,clues})=>{
      const source = clues.find(w=>w.hanja===question.from) ?? clues[0];
      return `<li><span lang="ko">${marked(source,reading.hanja)}</span> → <b lang="ko">${esc(reading.hanja)} · ${esc(reading.sound_ko)}</b> · ${esc(localized(reading,'meaning',lang()).join(', '))}</li>`;
    }).join('');
    const example = question.target.example;
    const translation = lang()==='ko' ? '' : question.target['example_'+lang()];
    const hint = localized(word,'semantic_hint',lang());
    return `<section class="inference-result"><h2 id="infer-result" tabindex="-1">${t(correct?'correct':'incorrect')}</h2>
      <p><b>${t('answer')}</b> · ${meaning(word)}</p><h3>${t('inferLinks')}</h3><ul>${parts}</ul>${hint?`<p>${esc(hint)}</p>`:''}
      <h3>${t('example')}</h3><p lang="ko">${esc(example)}</p>${translation?`<p>${esc(translation)}</p>`:''}
      <a href="#explore?${new URLSearchParams({word:word.word,hanja:word.hanja})}">${t('openWord')} ↗</a></section>`;
  }
  function draw() {
    const el = main();
    if (!turn.key) {
      el.innerHTML = `<section class="account-card inference-end"><h1 tabindex="-1">${t(order.length?'inferDone':'inferEmpty')}</h1>${inferenceStats(getAttempts(),t,lang())}${order.length?`<button class="primary-button" data-infer="replay">${t('inferReplay')}</button>`:''}</section>`;
      return;
    }
    const word = question.target.word, from = question.from;
    const previous = from && question.branches.flatMap(b=>b.clues).find(w=>w.hanja===from);
    const options = [word,...question.foils];
    const answered = Boolean(turn.selected);
    const index = order.indexOf(turn.key);
    const choices = turn.choices.map((key,i)=>{
      const w = options.find(option=>option.hanja===key);
      const label = answered && (key===turn.selected || key===turn.key) ? `<small>${key===turn.key?t('answer'):t('yourChoice')}</small>` : '';
      return `<button type="button" data-choice="${i}" ${answered?'disabled':''} class="${answered&&key===turn.key?'right':answered&&key===turn.selected?'wrong':''}"><span>${meaning(w)}</span>${label}</button>`;
    }).join('');
    const num = new Intl.NumberFormat(lang());
    el.innerHTML = `<section class="inference-card"><header class="inference-head"><h1 tabindex="-1">${t('inference')}</h1><span>${num.format(index+1)} / ${num.format(order.length)}</span></header>
      <h2>${t(from?'inferTransfer':'inferFirst')}</h2><p>${from?t('inferApply').replace('{word}',esc(previous.word)):t('inferIntro')}</p>
      <div class="inference-map"><div class="inference-root" lang="ko"><strong>${esc(word.word)}</strong><span>${esc(word.hanja)}</span></div>
      <div class="inference-branches">${question.branches.map(branchView).join('')}</div></div>
      ${turn.showing?`<h2 id="infer-ask" tabindex="-1">${t('inferAsk')}</h2><div class="inference-choices">${choices}</div>`:''}
      ${answered?feedback(word,turn.selected===turn.key):''}
      <div class="inference-actions">${!turn.showing?`<button class="primary-button" data-infer="choose">${t('inferChoose')}</button>`:''}
      ${!answered?`<button class="text-button" data-infer="skip">${t('inferSkip')}</button>`:
      failed?`<p role="alert">${t('inferSaveError')}</p><button class="secondary-button" data-infer="retry">${t('retry')}</button>`:
      `<button class="primary-button" data-infer="next" ${busy || !turn.saved?'disabled':''}>${t(index===order.length-1?'finish':!from?'inferTransfer':'next')}</button>`}</div></section>
      ${inferenceStats(getAttempts(),t,lang())}`;
  }
  let generation = 0;
  async function show(isCurrent) {
    const current = ++generation;
    const learner = owner();
    const live = () => current===generation && learner===owner() && isCurrent();
    main().innerHTML = `<div class="loading-panel" role="status">${t('loading')}</div>`;
    try {
      order = await getJSON('/api/inference') ?? [];
      if (!live()) return;
      turn ??= restore();
      if (turn.key) {
        const q = await getJSON('/api/inference?'+new URLSearchParams({target:turn.key}));
        if (!live()) return;
        question = q;
        const choices = [q.target.word,...q.foils].map(w=>w.hanja);
        if (turn.choices.length!==3 || !choices.every(key=>turn.choices.includes(key))) turn.choices = shuffle(choices);
        if (!choices.includes(turn.selected)) turn.selected = '';
        remember();
      }
      draw();
      if (turn.selected && !turn.saved && !busy && !failed) await save();
    } catch { if(live()) main().innerHTML=loadError(); }

    async function save() {
      const draft = turn, who = owner();
      busy=true; failed=false;
      if(live()) draw();
      try {
        await saveAttempt({target:draft.key,selected:draft.selected,hinted:Boolean(draft.hinted),transfer:Boolean(question.from)},who);
        if(turn===draft && owner()===who) {draft.saved=true;remember();}
      } catch { if(turn===draft && owner()===who) failed=true; }
      finally {
        if(turn===draft && owner()===who) {
          busy=false;
          if(main().querySelector('.inference-card')) draw();
        }
      }
    }
    if(!live())return;
    const panel=main().querySelector('.inference-card, .inference-end');
    // Redraws replace the card. Delegate to main and ignore events from later routes.
    if(!panel)return;
    main().onclick = async event => {
      if(!live())return;
      const button=event.target.closest('button');
      if(!button || button.disabled)return;
      if(button.dataset.branch!==undefined) {
        const i=Number(button.dataset.branch), expanded=!turn.opened.includes(i);
        turn.opened=expanded?[...turn.opened,i]:turn.opened.filter(k=>k!==i);
        if(!turn.selected)turn.hinted=true;
        remember();
        button.setAttribute('aria-expanded',String(expanded));
        button.lastElementChild.textContent=expanded?' −':' +';
        main().querySelector('#infer-clues-'+i).hidden=!expanded;
      } else if(button.dataset.choice!==undefined && !turn.selected) {
        turn.selected=turn.choices[Number(button.dataset.choice)];
        remember();draw();main().querySelector('#infer-result')?.focus();
        await save();
        if(live())main().querySelector(failed?'[data-infer="retry"]':'[data-infer="next"]')?.focus({preventScroll:true});
      } else if(button.dataset.infer==='choose') {
        turn.showing=true;remember();draw();main().querySelector('#infer-ask').focus();
      } else if(button.dataset.infer==='retry') {
        await save();
      } else if(['next','skip','replay'].includes(button.dataset.infer)) {
        const index=button.dataset.infer==='replay'?0:order.indexOf(turn.key)+1;
        turn=newTurn(order[index]??null);failed=false;remember();
        await show(isCurrent);
        if(isCurrent())main().querySelector('h1')?.focus();
      }
    };
  }
  return {show,resetOwner};
}
