/** Replay fusion material prompts from the shipping core through the browser
 * candidate adapter. No player database or server configuration is loaded. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {nativeDuelCardChoices,nativeDuelSelectableActionIds,nativeDuelPickerItems,nativeDuelSelectionStatus} from '../../../clients/web/duel-ui.js';

const python=String.raw`
import json,tempfile
from pathlib import Path
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from tests.web.python.resources import native_config,resource_config
catalog=Catalog(resource_config());engine=DuelEngine(native_config({'enforce_regulation':False}),catalog)
if not engine.available:raise RuntimeError(engine.error)
source='''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(24094653,0,0,LOCATION_HAND,0,POS_FACEDOWN)
for i=1,3 do Debug.AddCard(89631139,0,0,LOCATION_HAND,i,POS_FACEDOWN) end
Debug.AddCard(46986414,0,0,LOCATION_HAND,4,POS_FACEDOWN)
Debug.AddCard(23995346,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
for p=0,1 do
 for i=0,9 do Debug.AddCard(46986414,p,p,LOCATION_DECK,i,POS_FACEDOWN) end
end
Debug.ReloadFieldEnd()
'''
try:
 with tempfile.TemporaryDirectory() as folder:
  path=Path(folder)/'iterative-fusion.lua';path.write_text(source)
  key='test-iterative-fusion';catalog._puzzle_sources[key]=path
  try:
   room=engine.create_puzzle({'id':'player','name':'Player'},key,_seed=42)
   state=engine.snapshot(room,'player');errors=len(engine.core.errors)
   def respond(action):
    return engine.respond(room,'player',state['prompt']['id'],[action['id']])
   state=respond(next(a for a in state['prompt']['actions'] if a.get('kind')=='activate' and a['card']['code']==24094653))
   assert state['prompt']['kind']==18
   state=respond(state['prompt']['actions'][0])
   prompts=[];selected=[]
   for count in range(3):
    assert state['prompt']['kind']==26
    prompt=state['prompt'];prompts.append(prompt)
    next_materials=[a for a in prompt['actions'] if a.get('card') and not a.get('selected')]
    prior_materials=[a for a in prompt['actions'] if a.get('selected')]
    assert len(next_materials)==3-count and len(prior_materials)==count
    assert all(a['card']['code']==89631139 for a in next_materials)
    action=next_materials[0];selected.append(action['card']['sequence']);state=respond(action)
   assert state['prompt']['kind']==18
   state=respond(state['prompt']['actions'][0])
   assert state['prompt']['kind']==19
   state=respond(next(a for a in state['prompt']['actions'] if a.get('position')==1))
   assert state['prompt']['kind']==11
   assert len(engine.core.errors)==errors
   print(json.dumps({'prompts':prompts,'selected':selected,
    'field':[c['code'] for c in state['players'][0]['zones']['monster']],
    'grave':[c['code'] for c in state['players'][0]['zones']['grave']],
    'hand':[c['code'] for c in state['players'][0]['zones']['hand']]}))
  finally:catalog._puzzle_sources.pop(key,None)
finally:engine.close()
`;

test('native fusion separates next materials from undo choices and summons using the remaining legal materials',()=>{
  const run=spawnSync(process.env.YGO_TEST_PYTHON||'python3',['-c',python],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',maxBuffer:4*1024*1024,
  });
  assert.equal(run.status,0,run.stderr);
  const result=JSON.parse(run.stdout);
  assert.equal(new Set(result.selected).size,3,'each physical card is selected exactly once');
  for(const [index,prompt] of result.prompts.entries()) {
    const choices=nativeDuelCardChoices(prompt),items=nativeDuelPickerItems(prompt),
      next=items.filter(item=>!item.prior),prior=items.filter(item=>item.prior);
    assert.equal(next.length,3-index);assert.equal(prior.length,index);
    assert.ok(choices.every(action=>action.card.code===89631139));
    assert.deepEqual(nativeDuelSelectableActionIds(prompt),prompt.actions.map(action=>action.id));
    assert.ok(next.every(item=>!item.selected),'remaining materials are presented as next choices');
    assert.ok(prior.every(item=>item.selected && item.action.selected),'undo choices retain their prior-material marker');
    assert.ok(prior.every(item=>nativeDuelSelectionStatus(prompt,[item.action.id]).valid),'each prior material keeps a valid undo response');
    if(prior.length) {
      assert.equal(prior[0].groupStart,true,'prior materials begin a separate undo group');
      assert.notEqual(prior[0].group,next.at(-1).group);
    }
  }
  assert.deepEqual(result.field,[23995346]);assert.deepEqual(result.hand,[46986414]);
  assert.equal(result.grave.filter(code=>code===89631139).length,3);
});
