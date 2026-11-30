import assert from 'node:assert/strict';
import test from 'node:test';
import {inferenceTotals} from '../static/inference.mjs';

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
