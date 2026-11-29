/** CardListItem describes a physical pile entry, including duplicate codes. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,duelOverlayDOM,nativeCard,settleDuelUI} from './helpers/client-harness.mjs';

function fixture(name='extra',side=0,codes=[89631139,89631139]) {
  const h=harness(),ui=duelOverlayDOM(h),location={extra:64,grave:16,banished:32,deck:1}[name],
    cards=codes.map((code,sequence)=>({...nativeCard(side,location,sequence),code,
      position:sequence?1:8,card_hints:[{text:`物理卡片 ${sequence} 的记录`}]})),
    buttons=cards.filter(card=>card.code).map((card,index)=>{
      const button=h.node(`pile-card-${index}`);button.dataset.card=String(card.code);return button;
    });
  humanDuel(h,{actions:[]});
  h.override('inspectSceneCard',h.inspectSceneCard);
  h.S.duel.players[side].zones={[name]:cards};
  for(const card of cards.filter(card=>card.code))h.S.cards.set(card.code,{
    code:card.code,name:`卡片 ${card.code}`,desc:'原始卡文',type:0x11,atk:3000,def:2500,
  });
  h.queryLists.set('.native-zone-dialog [data-card]',buttons);
  const open=()=>h.selectSceneZone({player:side,zone:name,location,actions:[]});
  return {h,ui,cards,buttons,open,location,side};
}

test('duplicate extra-deck entries retain their owner, physical position and independent hint records',async()=>{
  const {h,ui,cards,buttons,open,location,side}=fixture('extra',1);open();
  const list=ui.root.firstChild;
  for(const [index,button] of buttons.entries()) {
    button.onclick({stopPropagation(){}});await settleDuelUI();
    assert.deepEqual(copy(h.S.duelInspector.ref),{player:side,location,sequence:index});
    assert.equal(h.S.duelInspector.position,cards[index].position);
    assert.match(h.node('#native-card-info').innerHTML,new RegExp(`物理卡片 ${index} 的记录`));
    assert.doesNotMatch(h.node('#native-card-info').innerHTML,new RegExp(`物理卡片 ${1-index} 的记录`));
    assert.equal(ui.root.firstChild,list,'reading an extra-deck entry leaves its list open');
  }
});

test('grave and banished entries pass their physical identities before closing their lists',async()=>{
  for(const name of ['grave','banished']) {
    const {h,ui,buttons,open,location}=fixture(name);open();
    buttons[1].onclick({stopPropagation(){}});await settleDuelUI();
    assert.equal(ui.root.firstChild,null);
    assert.deepEqual(copy(h.S.duelInspector.ref),{player:0,location,sequence:1});
    assert.match(h.node('#native-card-info').innerHTML,/物理卡片 1 的记录/);
  }
});

test('an entry displayed before a native move follows that card instead of its former pile slot',async()=>{
  const {h,cards,buttons,open}=fixture();open();
  const summoned={...cards[1],location:4,sequence:0,position:1,atk:4700};
  h.S.duel.events=[{id:1,type:'move',from:{player:0,location:64,sequence:1},
    to:{player:0,location:4,sequence:0},to_position:1}];
  h.S.duel.players[0].zones.extra=[cards[0]];
  h.S.duel.players[0].zones.monster=[summoned];
  buttons[1].onclick({stopPropagation(){}});await settleDuelUI();
  assert.deepEqual(copy(h.S.duelInspector.ref),{player:0,location:4,sequence:0});
  assert.match(h.node('#native-card-info').innerHTML,/data-live-stat="atk">4700/);
  assert.match(h.node('#native-card-info').innerHTML,/物理卡片 1 的记录/);
});

test('an entry displayed before an extra-deck shuffle cannot attach to a later same-code summon',async()=>{
  const {h,cards,buttons,open}=fixture();open();
  h.S.duel.events=[{id:1,type:'shuffle_extra',player:0,count:2},
    {id:2,type:'move',from:{player:0,location:64,sequence:0},to:{player:0,location:4,sequence:0},to_position:1}];
  h.S.duel.players[0].zones.extra=[cards[1]];
  h.S.duel.players[0].zones.monster=[{...cards[0],location:4,sequence:0,position:1,atk:9000}];
  buttons[0].onclick({stopPropagation(){}});await settleDuelUI();
  assert.equal(h.S.duelInspector.ref,null);
  assert.match(h.node('#native-card-info').innerHTML,/data-live-stat="atk">3000/);
  assert.doesNotMatch(h.node('#native-card-info').innerHTML,/9000|物理卡片/);
});

test('hidden pile entries render the owning player sleeve without becoming card lookups',()=>{
  const {h,ui,open}=fixture('extra',1,[89631139,0]);
  h.S.duel.players[1].appearance={protector:{image:'/assets/opponent-sleeve.png'}};
  h.S.duel.players[1].zones.extra[1]={code:0,player:1,location:64,sequence:1,position:8,
    name:'隐藏身份',desc:'秘密卡文',card_hints:[{text:'秘密记录'}]};
  open();
  assert.match(ui.root.innerHTML,/src="\/assets\/opponent-sleeve.png"[^>]*alt="背面卡片"[^>]*data-native-card-back="true"/);
  assert.doesNotMatch(ui.root.innerHTML,/data-card="0"|隐藏身份|秘密卡文|秘密记录/);
  assert.equal((ui.root.innerHTML.match(/data-card=/g)||[]).length,1);
});

test('detached pile entries cannot replace a later dialog or another room-epoch reader',async()=>{
  for(const change of ['dialog','epoch']) {
    const {h,ui,buttons,open}=fixture();open();const queued=buttons[0].onclick;
    if(change==='dialog')h.context.modal('另一窗口','新的内容');
    else h.S.duelEpoch++;
    const markup=ui.root.innerHTML,reading=h.S.duelInspector;
    queued({stopPropagation(){}});await settleDuelUI();
    assert.equal(h.S.duelInspector,reading);
    assert.equal(ui.root.innerHTML,markup);
  }
});
