/** Exercise the complete web picker using real shipping-core snapshots. */
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assert,copy,harness,humanDuel,duelOverlayDOM,settleDuelUI} from './helpers/client-harness.mjs';

const IMPERMANENCE=10045474,JET=30576089,TYRANT=11443677;
let nativeCases;
function fixtures() {
  if(nativeCases)return nativeCases;
  const python=String.raw`
import json
from tests.web.python.test_infinite_impermanence import InfiniteImpermanenceOperations,PICTURE_CARDS,IMPERMANENCE,JET,TYRANT
case=InfiniteImpermanenceOperations('test_pictured_multiple_targets_require_an_explicit_native_choice_and_disable_jet')
case.setUpClass();case.setUp()
results=[]
try:
 for phase in ('draw','battle'):
  for code in (JET,TYRANT):
   with case.scenario(PICTURE_CARDS) as (room,state):
    if phase=='battle':
     state=case.pass_chains(room,state)
     state=case.respond(room,state,kind='phase')
    chain=state
    activation=next(action for action in chain['prompt']['actions'] if action.get('kind')=='activate' and action.get('card',{}).get('code')==IMPERMANENCE)
    state=case.respond(room,state,kind='activate',code=IMPERMANENCE)
    target=state
    selected=next(action for action in target['prompt']['actions'] if action.get('card',{}).get('code')==code)
    responses=[]
    original=case.engine._native_response
    def trace(pointer,value):
     if isinstance(value,bytes):responses.append(list(value))
     return original(pointer,value)
    case.engine._native_response=trace
    try:
     state=case.respond(room,state,code=code,sequence=selected['card']['sequence'])
     state=case.pass_chains(room,state)
    finally:case.engine._native_response=original
    results.append({'phase':phase,'code':code,'chain':chain,'target':target,'resolved':state,
     'activationId':activation['id'],'targetId':selected['id'],'nativeTargetResponse':responses[0]})
 case.assertEqual(case.engine.core.errors,[])
finally:case.tearDown()
print(json.dumps(results))
`;
  const run=spawnSync(process.env.YGO_TEST_PYTHON || 'python3',['-c',python],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',maxBuffer:16*1024*1024,
  });
  assert.equal(run.status,0,run.stderr);
  nativeCases=JSON.parse(run.stdout);
  return nativeCases;
}

function setup(entry,{delayTarget=false}={}) {
  const h=harness(),ui=duelOverlayDOM(h),requests=[];
  humanDuel(h);h.S.user={id:'player',username:'player'};h.S.duel=copy(entry.chain);
  h.S.chainTiming='all';h.S.theme='light';
  h.override('layoutCurrentDuelPopup',()=>{});
  h.override('updateActionPanel',h.updateActionPanel);
  let remaining=0;
  h.setScene({get pendingPresentationDuration(){return remaining;},setSelection(){}});
  h.override('api',async(path,method,body)=>{
    assert.equal(path,`/api/duels/${entry.chain.id}/respond`);assert.equal(method,'POST');
    requests.push(copy(body));
    if(requests.length===1) {
      assert.deepEqual(copy(body),{prompt_id:entry.chain.prompt.id,action_ids:[entry.activationId]});
      if(delayTarget)remaining=550;
      return copy(entry.target);
    }
    assert.deepEqual(copy(body),{prompt_id:entry.target.prompt.id,action_ids:[entry.targetId]});
    return copy(entry.resolved);
  });
  h.updateActionPanel();
  return {h,ui,requests,releasePresentation(){remaining=0;}};
}

const candidates=h=>[...h.actionPanel().matchAll(/<button data-action-id="([^"]+)"[^>]*>(.*?)<\/button>/gs)];
async function assertTargetPicker(h,entry) {
  assert.equal(h.S.duel.prompt.kind,15);
  assert.equal(h.S.duel.prompt.id,entry.target.prompt.id);
  assert.deepEqual(copy(h.S.choices),[],'the activation choice cannot become a target choice');
  assert.equal(h.S.contextActions,null);assert.equal(h.S.contextRef,null);assert.equal(h.S.contextAnchor,null);
  assert.equal(h.S.chainEffectActions,null);assert.equal(h.S.chainEffectPromptId,null);
  assert.equal(h.S.fieldView,true,'all-field targets start in the native field selection mode');
  assert.equal(h.S.popupFieldHidden,false);assert.equal(h.node('#action-panel').dataset.mode,'field-select');
  assert.deepEqual(candidates(h),[],'field selection does not open a card list automatically');
  assert.match(h.node('#native-prompt-hint').textContent,/请选择要无效的卡/);
  assert.match(h.actionPanel(),/data-view-candidates/);assert.equal(h.node('#action-panel').hidden,false);
  // This regression verifies both card images and explicit confirmation, so
  // deliberately open the supported candidate view from the native field UI.
  await h.node('[data-view-candidates]').click();await settleDuelUI();
  assert.equal(h.S.fieldView,false);assert.equal(h.S.popupFieldHidden,false);
  assert.deepEqual(candidates(h).map(([,id])=>id),entry.target.prompt.actions.map(action=>action.id));
  assert.match(h.actionPanel(),/请选择要无效的卡/);
  const images=[...h.actionPanel().matchAll(/<img src="([^"]+)"/g)]
    .map(([,source])=>new URL(source.replaceAll('&amp;','&'),'https://client.test'));
  assert.deepEqual(images.map(image=>image.pathname),[JET,TYRANT].map(code=>`/card-image/${code}`));
  assert.ok(images.every(image=>image.origin==='https://client.test'),'both target images use the application resource endpoint');
  assert.equal(h.node('#action-panel').hidden,false);
}

for(const phase of ['draw','battle'])for(const code of [JET,TYRANT])test(`native ${phase} Impermanence opens all targets and preserves ${code===JET?'Jet negation':'Tyrant trap immunity'}`,async()=>{
  const entry=fixtures().find(entry=>entry.phase===phase&&entry.code===code),{h,requests}=setup(entry);
  h.chooseDuelAction(entry.activationId,{source:'keyboard',inspect:false});
  assert.deepEqual(copy(h.S.choices),[entry.activationId]);assert.equal(requests.length,0,'choosing the trap waits for its confirmation');
  // Folded field views and card context belong to the old activation prompt.
  h.S.popupFieldHidden=true;h.S.contextActions=[entry.activationId];
  h.S.contextRef={player:0,location:8,sequence:0};h.S.contextAnchor={anchorX:500,anchorY:300};
  h.confirmDuelActions();await settleDuelUI();
  assert.equal(requests.length,1);await assertTargetPicker(h,entry);
  h.chooseDuelAction(entry.targetId,{source:'keyboard',inspect:false});
  assert.equal(requests.length,1,'a target click cannot bypass the target confirmation');
  assert.deepEqual(copy(h.S.choices),[entry.targetId]);
  assert.equal(candidates(h).length,2,'selection retains both physical candidates');
  h.confirmDuelActions();await settleDuelUI();
  assert.equal(requests.length,2);
  assert.deepEqual(entry.nativeTargetResponse,[1,Number(entry.targetId)],'the browser ID selects the same native candidate index');
  const selected=h.S.duel.players[1].zones.monster.find(card=>card.code===code);
  assert.equal(Boolean(selected.status&1),code===JET);
  assert.deepEqual(h.S.duel.events.filter(event=>event.type==='targets').at(-1).targets,
    [{player:1,location:4,sequence:code===JET?0:1}]);
  assert.deepEqual(h.messages,[]);
});

test('a native target prompt waits for the preceding card animation, then restores the entire selectable UI',async()=>{
  const entry=fixtures().find(entry=>entry.phase==='battle'&&entry.code===JET),{h,requests,releasePresentation}=setup(entry,{delayTarget:true});
  h.chooseDuelAction(entry.activationId,{source:'keyboard',inspect:false});
  h.confirmDuelActions();await settleDuelUI();
  assert.equal(h.S.duel.prompt.id,entry.target.prompt.id);
  assert.equal(h.node('#action-panel').hidden,true,'the animation owns input while the rule prompt waits');
  h.chooseDuelAction(entry.targetId,{source:'keyboard',inspect:false});h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(copy(h.S.choices),[]);assert.equal(requests.length,1);
  releasePresentation();
  const wake=[...h.timers.entries()].find(([,timer])=>timer.delay===50);
  assert.ok(wake,'the shipping application schedules its presentation wake');
  h.timers.delete(wake[0]);wake[1].fn();await settleDuelUI();
  await assertTargetPicker(h,entry);
  h.chooseDuelAction(entry.targetId,{source:'keyboard',inspect:false});h.confirmDuelActions();await settleDuelUI();
  assert.equal(requests.length,2);assert.deepEqual(h.messages,[]);
});
