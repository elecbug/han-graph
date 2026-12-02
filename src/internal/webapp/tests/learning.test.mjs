import test from 'node:test';
import assert from 'node:assert/strict';
import {wordKey, normalizeSaved, createSession, createReviewSession, answerQuestion, sessionResult, practiceDraft, restorePracticeDraft} from '../static/learning.mjs';

const fraction={word:'분수',hanja:'分數'}, mathematics={word:'수학',hanja:'數學'}, fountain={word:'분수',hanja:'噴水'};
const questions=[{id:'first',word_level:'easy',answer:fraction,options:[fraction,mathematics]},{id:'second',word_level:'easy',answer:mathematics,options:[fraction,mathematics]}];

test('saved words retain homographs, remove duplicates and reject corrupt records',()=>{
  assert.notEqual(wordKey(fraction),wordKey(fountain));
  assert.deepEqual(normalizeSaved([fraction,fountain,fraction,null,{word:1,hanja:'水'},{}]),[fraction,fountain]);
  assert.deepEqual(normalizeSaved({}),[]);
});

test('scoring is locked after the first answer and records mistakes once',()=>{
  const session=createSession(questions,()=>0.99);
  assert.equal(answerQuestion(session,0,mathematics),true);
  assert.equal(answerQuestion(session,0,fraction),false);
  let result=sessionResult(session);
  assert.equal(result.correct,0);assert.equal(result.answered,1);assert.equal(result.complete,false);
  assert.equal(answerQuestion(session,1,mathematics),true);
  result=sessionResult(session);
  assert.equal(result.correct,1);assert.equal(result.total,2);assert.equal(result.complete,true);
  assert.deepEqual(result.mistakes.map(q=>q.id),['first']);
});

test('unrecognised answers and invalid question indexes do not change progress',()=>{
  const session=createSession(questions,()=>0.99);
  assert.equal(answerQuestion(session,99,fraction),false);
  assert.equal(answerQuestion(session,0,{word:'missing',hanja:'水'}),false);
  assert.equal(sessionResult(session).answered,0);
});

test('a saved round keeps question order, shuffled options and locked answers across a catalog translation update',()=>{
  const original=createSession(questions,()=>0.1);
  original.roundID='0123456789abcdef'.repeat(2);
  answerQuestion(original,0,original.questions[0].options[0]);
  const draft=JSON.parse(JSON.stringify(practiceDraft(original)));
  const updated=questions.map(q=>({...q,prompt_es:'Traducción actualizada',options:[...q.options].reverse()})).reverse();
  const restored=restorePracticeDraft(draft,updated,'student');
  assert.equal(restored.owner,'student');
  assert.deepEqual(practiceDraft(restored),draft);
  assert.equal(restored.questions[0].prompt_es,'Traducción actualizada');
  assert.equal(sessionResult(restored).correct,sessionResult(original).correct);
  assert.equal(answerQuestion(restored,0,restored.questions[0].answer),false);
  assert.equal(answerQuestion(restored,1,restored.questions[1].answer),true);
  assert.ok(sessionResult(restorePracticeDraft(practiceDraft(restored),updated,'student')).complete);
  assert.equal(sessionResult(original).answered,1);
});

test('a complete old pool still resumes after new questions expand its category',()=>{
  const session=createSession(questions,()=>0.99);
  session.roundID='b'.repeat(32);
  answerQuestion(session,0,session.questions[0].answer);
  const draft=practiceDraft(session);
  const expanded=[...questions,...Array.from({length:10},(_,i)=>({...questions[0],id:'later-'+i,edition:1}))];
  const restored=restorePracticeDraft(draft,expanded,'student');
  assert.deepEqual(practiceDraft(restored),draft);
  assert.equal(restorePracticeDraft({...draft,items:draft.items.slice(0,1)},expanded,'student'),null);
  const mixed=structuredClone(draft);
  mixed.items[0].id='later-0';
  assert.equal(restorePracticeDraft(mixed,expanded,'student'),null);
});

test('an invalid or obsolete draft never resumes with different questions, choices or answers',()=>{
  const session=createSession(questions,()=>0.99);
  session.roundID='a'.repeat(32);
  const draft=practiceDraft(session);
  assert.equal(restorePracticeDraft(draft,questions,null).answers.size,0);
  for(const damage of [
    d=>{d.roundID=[d.roundID]}, d=>{d.level='hard'}, d=>{d.items.pop()},
    d=>{d.items[0]=null}, d=>{d.items[0].id='removed'}, d=>{d.items[1]=d.items[0]},
    d=>{d.items[0].options.reverse();d.items[0].options[1]=d.items[0].options[0]},
    d=>{d.items[0].answer=wordKey(fountain)}, d=>{d.items[0].selected=wordKey(fountain)},
    d=>{d.items[1].selected=d.items[1].answer},
  ]) {
    const broken=structuredClone(draft);
    damage(broken);
    assert.equal(restorePracticeDraft(broken,questions,null),null);
  }
  const updated=questions.map(q=>q.id==='first'?{...q,answer:mathematics}:q);
  assert.equal(restorePracticeDraft(draft,updated,null),null);
});

test('a restarted session has no previous answers and does not mutate question data',()=>{
  const before=JSON.stringify(questions);
  const first=createSession(questions,()=>0.1);
  answerQuestion(first,0,first.questions[0].answer);
  const next=createSession(questions,()=>0.1);
  assert.equal(sessionResult(next).answered,0);
  assert.equal(JSON.stringify(questions),before);
  assert.deepEqual(new Set(next.questions.map(q=>q.id)),new Set(questions.map(q=>q.id)));
});

test('each round samples ten distinct questions from the whole pool and shuffles options',()=>{
  const pool=Array.from({length:100},(_,index)=>({id:`q-${index}`,word_level:'easy',answer:fraction,options:[fraction,mathematics]}));
  const before=JSON.stringify(pool);
  const first=createSession(pool,()=>0);
  const second=createSession(pool,()=>0.999999);
  assert.equal(first.questions.length,10);
  assert.equal(second.questions.length,10);
  assert.equal(new Set(first.questions.map(q=>q.id)).size,10);
  assert.notDeepEqual(first.questions.map(q=>q.id),second.questions.map(q=>q.id));
  assert.ok(first.questions.some(q=>Number(q.id.slice(2))>=10),'sampling must include questions beyond the first ten');
  assert.deepEqual(first.questions[0].options,[mathematics,fraction]);
  assert.deepEqual(second.questions[0].options,[fraction,mathematics]);
  for(let i=0;i<first.questions.length;i++) assert.equal(answerQuestion(first,i,first.questions[i].answer),true);
  assert.deepEqual(sessionResult(first),{total:10,answered:10,correct:10,mistakes:[],complete:true});
  assert.equal(sessionResult(second).answered,0);
  assert.equal(second.recorded,false);
  assert.equal(answerQuestion(first,10,fraction),false);
  assert.equal(JSON.stringify(pool),before);
});

test('practice pools with ten or fewer questions use every available question once',()=>{
  for(const size of [0,1,6,10]) {
    const pool=Array.from({length:size},(_,index)=>({id:`small-${index}`,word_level:'easy',answer:fraction,options:[fraction,mathematics]}));
    const session=createSession(pool,()=>0.5);
    assert.equal(session.questions.length,size);
    assert.equal(new Set(session.questions.map(q=>q.id)).size,size);
    assert.equal(sessionResult(session).total,size);
    assert.equal(sessionResult(session).complete,false);
  }
});

test('a random exam samples the entire eligible pool without fixed contrast slots',()=>{
  const make=(id,extra)=>({...questions[0],id,...extra});
  const contrasts=Array.from({length:10},(_,i)=>make('c'+i,{contrast_group:'group'}));
  const general=Array.from({length:10},(_,i)=>make('g'+i,{}));
  const unrelated=make('excluded',{word_level:'hard'});
  // With no Fisher–Yates swaps, either type can fill the whole exam.
  for(const [first,second] of [[general,contrasts],[contrasts,general]]) {
    const pool=[unrelated,...first,...second];
    const exam=createSession(pool,()=>0.99999);
    assert.deepEqual(exam.questions.map(q=>q.id),first.map(q=>q.id));
  }
});

test('homonym choices and corrupt options never enter a practice round',()=>{
  const homonyms={...questions[0],id:'homonyms',options:[fraction,fountain]};
  const spaced={...questions[0],id:'spaced',options:[fraction,{word:'분 수',hanja:'噴水'}]};
  const decomposed={...questions[0],id:'decomposed',options:[fraction,{word:'분수'.normalize('NFD'),hanja:'噴水'}]};
  const corrupt=[null,{...questions[0],id:"null-answer",answer:null},{...questions[0],id:'null-option',options:[fraction,null]},{...questions[0],id:'blank',options:[fraction,{word:' ',hanja:'水'}]},{...questions[0],id:'missing-answer',answer:{word:'없음',hanja:'無'}}];
  assert.deepEqual(createSession([homonyms,spaced,decomposed,...corrupt,...questions],()=>0.9).questions.map(q=>q.id),['first','second']);
});


test('review prefers another context for the exact word, includes short rounds and restores their sources',()=>{
  const original={...questions[0],prompt_ko:'피자 한 판을 나눠요.'};
  const alternate={...original,id:'different',prompt_ko:'분자와 분모를 써요.'};
  const duplicatePrompt={...original,id:'same-text'};
  const homonym={...original,id:'water',answer:fountain,options:[fountain,mathematics]};
  const hard={...questions[1],word_level:'hard'};
  const round='b'.repeat(32);
  const targets=[{question:original.id,answer:fraction,round_id:round},{question:hard.id,answer:mathematics,round_id:round}];
  const pool=[original,duplicatePrompt,homonym,alternate,hard];
  const session=createReviewSession(pool,targets,()=>0);
  assert.deepEqual(session.questions.map(q=>q.id).sort(),['different',hard.id].sort());
  session.roundID='c'.repeat(32);
  answerQuestion(session,0,session.questions[0].answer);
  const draft=practiceDraft(session);
  assert.deepEqual(practiceDraft(restorePracticeDraft(draft,pool,'student')),draft);
  assert.equal(restorePracticeDraft({...draft,level:'easy'},pool,'student'),null);
  assert.equal(restorePracticeDraft({...draft,tag:'gosaseongeo'},pool,'student'),null);
  delete draft.items[0].source;
  assert.equal(restorePracticeDraft(draft,pool,'student'),null);
  assert.deepEqual(createReviewSession([original,homonym],[...targets,targets[0]]).questions.map(q=>q.id),[original.id]);
});
