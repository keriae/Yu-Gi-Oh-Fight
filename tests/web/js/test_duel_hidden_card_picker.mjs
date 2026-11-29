import test from 'node:test';
import {assert,copy,harness,humanDuel,settleDuelUI} from './helpers/client-harness.mjs';

const defaultBack='/assets/mac-appearance/sleeve/1070001.png';
function fixture() {
  const h=harness(),calls=[];
  humanDuel(h,{kind:15,title:'请选择要除外的卡',min:1,max:1,cancelable:false,
    actions:[
      {id:'visible',kind:'select',label:'选择真正之光',card:{code:62089826,name:'真正之光',player:1,location:8,sequence:0,position:5,type:4}},
      ...[1,2].map(sequence=>({id:`hidden-${sequence}`,kind:'select',label:'选择未知卡片',
        card:{code:0,name:'未知卡片',player:1,location:8,sequence,position:10,image:'/card-back.svg'}})),
    ]});
  h.override('layoutCurrentDuelPopup',()=>{});
  h.override('api',async(path,_method,body)=>{
    calls.push({path,body:copy(body)});
    return {...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:null};
  });
  return {h,calls};
}
function candidates(h) {
  return new Map([...h.actionPanel().matchAll(/<button data-action-id="([^"]+)"[^>]*>(.*?)<\/button>/gs)]
    .map(([,id,markup])=>[id,markup]));
}

test('a mixed public and hidden target picker gives every physical card an image without exposing a hidden identity',()=>{
  const {h}=fixture(),items=candidates(h);
  assert.equal(items.size,3);
  assert.match(items.get('visible'),/<img src="\/card-image\/62089826\?locale=zh-CN&amp;style=OCG_TCG&amp;width=352"/);
  for(const id of ['hidden-1','hidden-2']) {
    assert.match(items.get(id),new RegExp(`<img src="${defaultBack}" alt="未知卡片" decoding="async" data-native-card-back="true">`));
    assert.doesNotMatch(items.get(id),/\/card-image\/|\/card-art\//);
    assert.match(items.get(id),/选择未知卡片/);
  }
});

test('hidden target images use the owning player sleeve and its public preview fallback',()=>{
  const {h}=fixture();
  h.S.duel.players[0].appearance={protector:{image:'/appearance/self-sleeve.png'}};
  h.S.duel.players[1].appearance={protector:{image:'/appearance/opponent-sleeve.png'}};
  for(const id of ['hidden-1','hidden-2'])assert.match(candidates(h).get(id),/<img src="\/appearance\/opponent-sleeve\.png"/);
  h.S.duel.players[1].appearance.protector.preview_unavailable=true;
  for(const id of ['hidden-1','hidden-2'])assert.match(candidates(h).get(id),new RegExp(`<img src="${defaultBack}"`));
});

test('two hidden targets retain independent selection and confirmation responses after adding their card backs',async()=>{
  for(const id of ['hidden-1','hidden-2']) {
    const {h,calls}=fixture();
    h.chooseDuelAction(id,{inspect:false});
    assert.deepEqual(copy(h.S.choices),[id]);assert.deepEqual(calls,[]);
    const items=candidates(h);
    assert.match(items.get(id),/<b>✓/);
    assert.doesNotMatch(items.get(id==='hidden-1'?'hidden-2':'hidden-1'),/<b>✓/);
    h.bindDuelActions();await h.node('[data-submit-actions]').click();await settleDuelUI();
    assert.equal(calls.length,1);
    assert.deepEqual(calls[0].body,{prompt_id:'human-p1',action_ids:[id]});
  }
});
