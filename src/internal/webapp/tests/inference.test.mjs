import assert from 'node:assert/strict';
import test from 'node:test';
import {inferenceTotals, sampleInferenceExam} from '../static/inference.mjs';

test('transfer rates count only correct answers reached without a clue, over all attempted transfer words',()=>{
  const attempts=[
    {target:'織造',selected:'織造',hinted:true,transfer:false},
    {target:'毛織物',selected:'毛織物',hinted:false,transfer:true},
    {target:'風向',selected:'風向',hinted:true,transfer:true},
    {target:'入港',selected:'出港',hinted:false,transfer:true},
  ];
  assert.deepEqual(inferenceTotals([]),[[0,0],[0,0]]);
  assert.deepEqual(inferenceTotals(attempts),[[1,1],[1,3]]);
});

test('each exam draws five distinct pairs and retains the core-to-transfer order', () => {
  const catalog = Array.from({length:250}, (_,i)=>String(i));
  const samples = new Set();
  for (let n=0; n<20; n++) {
    const exam = sampleInferenceExam(catalog, ()=>n/20);
    assert.equal(new Set(exam).size,10);
    for (let i=0; i<10; i+=2) {
      const index = catalog.indexOf(exam[i]);
      assert.equal(index%2,0);
      assert.equal(exam[i+1],catalog[index+1]);
    }
    samples.add(exam.join(','));
  }
  assert.ok(samples.size>1);
  assert.deepEqual(sampleInferenceExam(catalog.slice(0,8)),[]);
  assert.deepEqual(sampleInferenceExam(catalog.slice(0,10),()=>0.999),catalog.slice(0,10));
});
