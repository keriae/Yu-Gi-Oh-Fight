import test from 'node:test';
import assert from 'node:assert/strict';
import {cardFacts,renderNativeDeckDetail,renderNativeCardDialog,deckDisplayGroups} from '../../../clients/web/native-deck-detail.js';
const text=value=>value.replace(/<br>/g,'\n').replace(/<[^>]+>/g,'');
const facts=card=>{const result=cardFacts(card);return{type:text(result.type),parameters:text(result.parameters)};};
test('normal monsters show native attribute, race, type and multiline parameters',()=>{
  assert.deepEqual(facts({type:0x11,race:0x2000,attribute:16,level:8,atk:3000,def:2500}),{type:'光  【龙族/通常】',parameters:'等级 8\nATK 3000   DEF 2500'});
});
test('native subtype order retains synchro, pendulum, tuner and effect together',()=>{
  const result=facts({type:0x1003021,race:1,attribute:2,level:4,atk:1800,def:1000,lscale:0,rscale:8});
  assert.equal(result.type,'水  【战士族/同调/灵摆/调整/效果】');assert.equal(result.parameters,'等级 4\nATK 1800   DEF 1000\n灵摆刻度 0 / 8');
  assert.equal(facts({type:0xe1,race:1,attribute:1}).type,'地  【战士族/仪式/效果】');
});
test('link arrows and count use the explicit marker, with traditional cdb DEF fallback',()=>{
  for(const marker of[{link_marker:0x45,def:0},{def:0x45}]){
    const result=facts({type:0x4000021,race:0x1000000,attribute:32,level:7,atk:2300,...marker});
    assert.equal(result.type,'暗  【电子界族/连接/效果】');assert.equal(result.parameters,'LINK-3   ATK 2300\n连接箭头 ↖ ↙ ↘');assert.equal(result.parameters.includes('DEF'),false);
  }
  assert.equal(facts({type:0x4000021,level:2,atk:1000,link_marker:0x100,def:0x45}).parameters,'LINK-1   ATK 1000\n连接箭头 ↗');
  assert.equal(facts({type:0x4000021,level:2,atk:1000}).parameters,'LINK-2   ATK 1000\n连接箭头 —');
});
test('xyz uses rank and unknown attack/defense use native question marks',()=>{
  assert.equal(facts({type:0x800021,race:0x1000,attribute:4,level:4,atk:-1,def:-2}).parameters,'阶级 4\nATK ?   DEF ?');
  assert.equal(facts({type:0x21,race:0x1000,attribute:4,level:2}).parameters,'等级 2\nATK ?   DEF ?');
});
test('spell and trap subtypes retain native precedence and labels',()=>{
  const cases=[[2,'通常魔法'],[0x10002,'速攻魔法'],[0x20002,'永续魔法'],[0x40002,'装备魔法'],[0x82,'仪式魔法'],[0x90002,'场地魔法'],[4,'通常陷阱'],[0x100004,'反击陷阱'],[0x120004,'永续陷阱']];
  for(const [type,subtype]of cases){const result=facts({type});assert.equal(result.type,type&2?'【魔法】':'【陷阱】');assert.equal(result.parameters,subtype);}
});
test('all native optional monster types remain visible before normal/effect',()=>{
  const type=1|0x20|0x100|0x200|0x400|0x800|0x200000|0x400000;
  assert.equal(facts({type,race:0x80000,attribute:8}).type,'风  【爬虫类族/陷阱怪兽/灵魂/同盟/二重/反转/卡通/效果】');
});
test('an empty construction shows the native empty state while unloaded populated cards keep their loading state',()=>{
  const empty={name:'新卡组',main:[],extra:[],side:[]};
  const html=renderNativeDeckDetail(empty,{personal:true});
  assert.match(html,/构筑暂无卡片/);assert.doesNotMatch(html,/正在读取卡片|\/card-art\/undefined/);
  assert.match(html,/\/card-art\/0/);assert.match(html,/data-edit-detail/);
  const pending=renderNativeDeckDetail({...empty,cover:123,extra:[123]},{personal:true,selected:123});
  assert.match(pending,/正在读取卡片/);assert.doesNotMatch(pending,/构筑暂无卡片/);assert.match(pending,/\/card-art\/123/);
});
test('the server native zero cover stays a card back even when a side card or extra nonmonster exists',()=>{
  const html=renderNativeDeckDetail({name:'无怪兽封面',cover:0,main:[],extra:[123],side:[456]},{personal:true});
  assert.match(html,/\/card-art\/0/);assert.doesNotMatch(html,/\/card-art\/(123|456)/);
});
test('construction display preserves every physical position without reading type or rarity metadata',()=>{
  const cards=Object.freeze([300,100,300,200]);
  const groups=deckDisplayGroups(cards,{order:'construction',cardForCode:()=>assert.fail('no card lookup is needed'),rarityForCode:()=>assert.fail('no rarity lookup is needed')});
  assert.deepEqual(groups,[{type:null,label:null,cards:[{code:300,index:0},{code:100,index:1},{code:300,index:2},{code:200,index:3}]}]);
});
test('type display sorts monsters, spells and traps by rarity while retaining duplicate physical indices and stable ties',()=>{
  const cards=Object.freeze([10,20,30,40,50,60,40,70,80]),types={10:2,20:1,30:4,40:1,50:2,60:1,70:5},
    rarities={20:'shine',30:'millennium',40:'royal',50:'gold',70:'royal',80:'millennium'};
  const groups=deckDisplayGroups(cards,{order:'type-rarity',cardForCode:code=>types[code]?{type:types[code]}:null,rarityForCode:code=>rarities[code]||'normal'});
  assert.deepEqual(groups.map(group=>[group.type,group.cards.map(({code,index})=>[code,index])]),[
    ['monster',[[40,3],[40,6],[70,7],[20,1],[60,5]]],['spell',[[50,4],[10,0]]],['trap',[[30,2]]],['other',[[80,8]]],
  ]);
  assert.deepEqual(cards,[10,20,30,40,50,60,40,70,80]);
});
test('native detail uses one continuous grid per region while retaining quantities and selected cards in both display modes',()=>{
  const deck={name:'分组展示',main:[10,20,30,20],extra:[40],side:[30,10]},types={10:2,20:1,30:4,40:0x2001};
  const card={code:20,name:'测试怪兽',type:types[20]},html=renderNativeDeckDetail(deck,{order:'type-rarity',selected:20,card,cardForCode:code=>({type:types[code]})});
  assert.match(html,/data-deck-display-order/);assert.match(html,/<option value="type-rarity" selected>/);
  assert.doesNotMatch(html,/data-deck-type=|native-deck-type-heading|组内稀有度/);
  assert.equal([...html.matchAll(/class="native-deck-card-grid"/g)].length,3);
  assert.deepEqual([...html.matchAll(/data-detail-inspect="(\d+)"/g)].map(match=>Number(match[1])),[20,10,30,40,10,30]);
  assert.match(html,/class="native-deck-card selected" data-detail-inspect="20" data-code="20" data-quantity="2"/);
  assert.deepEqual([...html.matchAll(/<img src="\/card-image\/(\d+)\?width=352"[^>]*loading="lazy" decoding="async"/g)].map(match=>Number(match[1])),[20,10,30,40,10,30]);
  assert.match(html,/<div class="native-inspector-art"><img src="\/card-image\/20"/);
  assert.match(renderNativeCardDialog(card),/<div class="native-card-dialog-facts"><img src="\/card-image\/20"/);
  const original=renderNativeDeckDetail(deck);
  assert.doesNotMatch(original,/data-deck-type=/);
  assert.match(original,/<option value="construction" selected>/);
});
