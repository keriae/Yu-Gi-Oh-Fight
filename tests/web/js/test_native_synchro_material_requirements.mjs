/** A real synchro recipe supplies the A/B material categories through the
 * core's locked tuner and legal non-tuners, rather than guessed card labels. */
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assert,copy,harness,humanDuel,settleDuelUI} from './helpers/client-harness.mjs';
import {nativeDuelPickerItems,nativeDuelSelectionStatus,nativeDuelSelectableActionIds,nativeDuelSelectionSummary} from '../../../clients/web/duel-ui.js';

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
Debug.AddCard(79814787,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,2,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,3,POS_FACEUP_ATTACK)
Debug.AddCard(59822133,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
for p=0,1 do
 for i=0,9 do Debug.AddCard(46986414,p,p,LOCATION_DECK,i,POS_FACEDOWN) end
end
Debug.ReloadFieldEnd()
'''
try:
 with tempfile.TemporaryDirectory() as folder:
  path=Path(folder)/'synchro-materials.lua';path.write_text(source)
  key='test-synchro-material-requirements';catalog._puzzle_sources[key]=path
  try:
   room=engine.create_puzzle({'id':'player','name':'Player'},key,_seed=42)
   state=engine.snapshot(room,'player');errors=len(engine.core.errors)
   summon=next(a for a in state['prompt']['actions'] if a.get('kind')=='special' and a['card']['code']==59822133)
   state=engine.respond(room,'player',state['prompt']['id'],[summon['id']])
   initial=state;prompt=state['prompt']
   assert prompt['kind']==23 and prompt['target']==9
   assert [c['code'] for c in prompt['mandatory']]==[79814787]
   assert len(prompt['actions'])==2 and all(a['card']['code']==89631139 for a in prompt['actions'])
   material=prompt['actions'][0]
   state=engine.respond(room,'player',prompt['id'],[material['id']]);after_materials=state
   assert state['prompt']['kind']==18
   state=engine.respond(room,'player',state['prompt']['id'],[state['prompt']['actions'][0]['id']])
   assert state['prompt']['kind']==19
   position=next(a for a in state['prompt']['actions'] if a.get('position')==1)
   state=engine.respond(room,'player',state['prompt']['id'],[position['id']])
   assert len(engine.core.errors)==errors
   print(json.dumps({'initial':initial,'after_materials':after_materials,'material':material['id'],
    'field':[c['code'] for c in state['players'][0]['zones']['monster']],
    'grave':[c['code'] for c in state['players'][0]['zones']['grave']]}))
  finally:catalog._puzzle_sources.pop(key,None)
finally:engine.close()
`;

test('Blue-Eyes Spirit Dragon uses a locked tuner and one legal Blue-Eyes non-tuner through the real core and Web picker',async()=>{
  const run=spawnSync(process.env.YGO_TEST_PYTHON||'python3',['-c',python],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',maxBuffer:4*1024*1024,
  });
  assert.equal(run.status,0,run.stderr);
  const result=JSON.parse(run.stdout),prompt=result.initial.prompt,
    items=nativeDuelPickerItems(prompt),selected=[result.material];
  assert.equal(items[0].mandatory,true);assert.equal(items[0].selected,true);
  assert.equal(items[0].action.card.type&0x1000,0x1000,'the core locks the required tuner');
  assert.ok(items.slice(1).every(item=>!(item.action.card.type&0x1000) && item.action.card.code===89631139));
  assert.equal(nativeDuelSelectionStatus(prompt,[]).valid,false);
  assert.equal(nativeDuelSelectionStatus(prompt,selected).valid,true);
  assert.equal(nativeDuelSelectionStatus(prompt,prompt.actions.map(action=>action.id)).valid,false,'a second level-eight Blue-Eyes cannot satisfy level nine');
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,selected),selected);
  const summary=nativeDuelSelectionSummary(prompt,selected);
  assert.equal(summary.progress,'已选 2 张');assert.equal(summary.detail,'素材总值 9 / 9');

  const h=harness(),requests=[];humanDuel(h);
  h.S.user={id:'player',username:'Player'};h.S.duel=copy(result.initial);
  h.override('api',async(_path,_method,body)=>{requests.push(copy(body));return copy(result.after_materials);});
  assert.match(h.actionPanel(),/data-mandatory-material="0"/);
  h.chooseDuelAction(result.material,{source:'keyboard',inspect:false});
  assert.equal(requests.length,0);assert.match(h.actionPanel(),/已选 2 张/);
  const other=prompt.actions.find(action=>action.id!==result.material);
  h.chooseDuelAction(other.id,{source:'keyboard',inspect:false});
  assert.deepEqual(copy(h.S.choices),selected,'the remaining impossible non-tuner is inspectable but cannot be added');
  h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(requests,[{prompt_id:prompt.id,action_ids:selected}]);
  assert.equal(h.S.duel.prompt.kind,18,'confirm advances to the actual placement prompt');
  assert.deepEqual(result.field.sort((a,b)=>a-b),[59822133,89631139,46986414].sort((a,b)=>a-b));
  assert.deepEqual(result.grave.sort((a,b)=>a-b),[79814787,89631139].sort((a,b)=>a-b));
});
