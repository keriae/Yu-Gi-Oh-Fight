import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeMovementEvents, reconcileHandOrigins,nativeMovementSkip,nativeMovementMessageSpec} from '../../../clients/web/duel-movement.js';

const BLUE_EYES = 89631139, ALTERNATIVE = 38517737, VEILER = 97268402, ASH = 14558127;
const cards = (codes, location) => codes.map((code, sequence) => ({code, location, sequence}));
const player = ({hand = [], deck = 0, grave = [], spell = []} = {}) => ({zones: {
  hand: cards(hand, 2), deck: cards(Array(deck).fill(0), 1),
  grave: cards(grave, 16), spell: cards(spell, 8),
}});
const snapshot = (first, second = {}) => ({players: [player(first), player(second)]});
const ref = (location, sequence, player = 0) => ({player, location, sequence});
const move = (id, from, to, code) => ({id, type: 'move', from, to,
  from_position: from.location === 16 ? 5 : 10,
  to_position: to.location === 16 || to.location === 8 ? 5 : 10,
  ...(code ? {card: {code}} : {}),
});
const origin = (name, code) => ({record: {name, card: {code}}});

test('same-location piles and overlay rule/extra moves preserve logical slots without native card motion',()=>{
  for(const location of [1,16,32,64])assert.equal(nativeMovementSkip(move(1,ref(location,0),ref(location,1))),true);
  assert.equal(nativeMovementSkip(move(1,ref(4,0),ref(4,1))),false);
  assert.equal(nativeMovementSkip({...move(1,ref(4,0),ref(64,0)),from_overlay:true}),true);
  assert.equal(nativeMovementSkip({...move(1,ref(132,0),ref(16,0)),reason:0x400}),true);
  assert.equal(nativeMovementSkip({...move(1,ref(132,0),ref(16,0)),reason:0x40}),false);
  const events=[move(1,ref(16,0),ref(16,1),BLUE_EYES)],final=snapshot({grave:[ASH,BLUE_EYES]}),saved=structuredClone(events),result=nativeMovementEvents(events,final);
  assert.equal(result.length,1,'skip cannot remove the authoritative slot relocation');
  assert.equal(result[0].animation_skip,true);assert.deepEqual(result[0].to,ref(16,1));assert.deepEqual(events,saved);
});

test('matching returns to deck stagger BEFORE starting each overlapping native MOVE and await only the final MOVE',()=>{
  const events=[move(1,ref(16,0),ref(1,0),BLUE_EYES),move(2,ref(16,0),ref(1,0),ASH),move(3,ref(16,0),ref(1,0),VEILER),{id:4,type:'shuffle_hand',player:0,count:1}],
    result=nativeMovementEvents(events,snapshot({deck:3,hand:[ALTERNATIVE]}));
  assert.deepEqual(result.map(event=>[event.native_move_sync,event.native_move_delay]),[[2,150],[2,150],[0,0]]);
  assert.equal(nativeMovementMessageSpec(events[0],move(2,ref(2,0),ref(1,0))).native_move_sync,0,'a different source location breaks the matching return series');
  assert.equal(nativeMovementMessageSpec(events[0],{type:'confirm'}).native_move_sync,0,'a public non-MOVE message cannot be skipped');
});

test('consecutive grave/remove sends overlap until the original moving-to count reaches four',()=>{
  const current=move(1,ref(4,0),ref(16,0)),next=move(2,ref(4,1),ref(32,0)),counter=new Map([['0:32',3]]);
  assert.equal(nativeMovementMessageSpec(current,next,counter).native_move_sync,1);
  counter.set('0:32',4);assert.equal(nativeMovementMessageSpec(current,next,counter).native_move_sync,0);
  assert.equal(nativeMovementMessageSpec(current,{type:'confirm'}).native_move_sync,0);
});

test('native SWAP captures both previous arrivals before moving either card trail',()=>{
  const a=ref(4,0),b=ref(4,1),events=[move(1,ref(1,39),a,BLUE_EYES),move(2,ref(1,38),b,ALTERNATIVE),
    {id:3,type:'swap',native_message:55,moves:[{from:a,to:b,from_position:1,to_position:1,card:{code:BLUE_EYES}},{from:b,to:a,from_position:4,to_position:4,card:{code:ALTERNATIVE}}]},
    {id:4,type:'confirm',cards:[{at:a,card:{code:ALTERNATIVE}},{at:b,card:{code:BLUE_EYES}}]}],final=snapshot({deck:38}),saved=structuredClone(events);
  final.players[0].zones.monster=cards([ALTERNATIVE,BLUE_EYES],4);
  const result=nativeMovementEvents(events,final);
  assert.deepEqual(result.map(event=>event.card.code),[BLUE_EYES,ALTERNATIVE,BLUE_EYES,ALTERNATIVE]);
  assert.deepEqual(result.slice(2).map(event=>[event.id,event.from.sequence,event.to.sequence,event.swap]),[[3,0,1,true],[3,1,0,true]]);
  assert.deepEqual(events,saved,'the two confirmations never overwrite the other card trail');
});

test('reversed draw retains only the supplied public top identity and explicit source face',()=>{
  const final=snapshot({deck:38,hand:[BLUE_EYES,0]}),events=[{id:1,type:'draw',player:0,count:2,deck_reversed:true,from_position:1,cards:[{code:BLUE_EYES},{code:0}]}];
  const result=nativeMovementEvents(events,final);
  assert.deepEqual(result.map(event=>event.from_position),[1,1]);
  assert.equal(result[0].card.code,BLUE_EYES);assert.equal(result[1].card,undefined);
});

test('position changes remain ordered same-slot movements without changing zone counts',()=>{
  const at=ref(4,2),events=[{id:1,type:'position',at,from_position:8,position:4,card:{code:BLUE_EYES}},move(2,at,ref(16,0),BLUE_EYES)],
    final=snapshot({grave:[BLUE_EYES]}),original=structuredClone(events),movements=nativeMovementEvents(events,final);
  assert.deepEqual(movements.map(event=>event.type),['position','move']);
  assert.deepEqual(movements[0].from,at);assert.deepEqual(movements[0].to,at);
  assert.equal(movements[0].to_position,4);assert.equal(movements[0].fromCount,movements[0].toCount);
  assert.equal(movements[1].toCount,1);assert.deepEqual(events,original);
});

// These compact sequences were observed with the shipping core, seed 42.
// MOVE/DRAW GPS are intermediate wire slots; the returned hand may be shuffled.
test('Trade-In removes the spell and its cost before drawing exactly two top cards', () => {
  const events = [
    move(4, ref(2, 0), ref(8, 0), 38120068),
    move(6, ref(2, 0), ref(16, 0), BLUE_EYES),
    {id: 9, type: 'draw', player: 0, count: 2},
    move(11, ref(8, 0), ref(16, 1), 38120068),
  ];
  const final = snapshot({hand: [VEILER, BLUE_EYES, ALTERNATIVE], deck: 8, grave: [BLUE_EYES, 38120068]});
  const original = structuredClone({events, final});
  const movements = nativeMovementEvents(events, final), draws = movements.filter(event => event.type === 'draw');
  assert.equal(movements.length, 5);
  assert.deepEqual(movements.map(event => event.id), [4, 6, 9, 9, 11]);
  assert.deepEqual(movements.slice(0, 2).map(event => event.fromCount), [3, 2]);
  assert.deepEqual(draws.map(event => event.from), [ref(1, 9), ref(1, 8)]);
  assert.deepEqual(draws.map(event => event.to), [ref(2, 1), ref(2, 2)]);
  assert.deepEqual(draws.map(event => [event.fromCount, event.toCount]), [[10, 3], [10, 3]]);
  assert.deepEqual({events, final}, original, 'planning cannot mutate the authoritative events or snapshot');
});

test('Pot of Greed draws only the two arrivals, retaining the earlier two hand slots', () => {
  const final = snapshot({hand: [VEILER, ASH, BLUE_EYES, ALTERNATIVE], deck: 8, grave: [55144522]});
  const movements = nativeMovementEvents([
    {id: 8, type: 'draw', player: 0, count: 2},
    move(10, ref(8, 0), ref(16, 0), 55144522),
  ], final);
  const draws = movements.filter(event => event.type === 'draw');
  assert.equal(draws.length, 2, 'the complete resulting hand is not a draw group');
  assert.deepEqual(draws.map(event => event.to.sequence), [2, 3]);
  assert.deepEqual(draws.map(event => event.from.sequence), [9, 8]);
  assert.ok(draws.every(event => event.fromCount === 10 && event.toCount === 4));
});

test('Melody searches two cards without converting the existing hand card into an arrival', () => {
  const final = snapshot({hand: [VEILER, ALTERNATIVE, BLUE_EYES], deck: 8, grave: [46986414, 48800175]});
  const events = [
    move(9, ref(1, 9), ref(2, 1)),
    move(10, ref(1, 8), ref(2, 2)),
    {id: 11, type: 'confirm', player: 1, count: 2, cards: []},
    move(13, ref(8, 0), ref(16, 1), 48800175),
  ];
  const movements = nativeMovementEvents(events, final);
  assert.equal(movements.filter(event => event.to.location === 2).length, 2);
  assert.ok(movements.every(event => event.type !== 'draw'));
  assert.deepEqual(movements.slice(0, 2).map(event => event.toCount), [2, 3]);

  const retained = origin('existing Veiler', VEILER);
  const firstArrival = {record: null, event: events[0]}, secondArrival = {record: null, event: events[1]};
  const origins = new Map([['0:2:0', retained], ['0:2:1', firstArrival], ['0:2:2', secondArrival]]);
  reconcileHandOrigins(origins, final);
  assert.strictEqual(origins.get('0:2:0'), retained);
  assert.deepEqual(new Set(origins.values()), new Set([retained, firstArrival, secondArrival]));
  assert.equal([...origins.values()].filter(entry => !entry.record).length, 2);
  assert.equal(retained.record.card.code, VEILER);
});

test('a received Melody confirmation binds both pre-shuffle arrivals to their correct final cards', () => {
  // Native CONFIRM31 reveals Blue-Eyes at hand1 and Alternative at hand2;
  // SHUFFLE_HAND then exchanges them. This confirmation is recipient-scoped.
  const firstMove = move(9, ref(1, 9), ref(2, 1)), secondMove = move(10, ref(1, 8), ref(2, 2));
  const confirmation = {id: 11, type: 'confirm', native_message: 31, player: 1, count: 2, cards: [
    {index: 0, at: ref(2, 1), card: {code: BLUE_EYES, ...ref(2, 1)}},
    {index: 1, at: ref(2, 2), card: {code: ALTERNATIVE, ...ref(2, 2)}},
  ]};
  const final = snapshot({hand: [VEILER, ALTERNATIVE, BLUE_EYES], deck: 8});
  const sourceEvents = [firstMove, secondMove, confirmation], saved = structuredClone(sourceEvents);
  const movements = nativeMovementEvents(sourceEvents, final);
  assert.deepEqual(movements.map(event => event.card.code), [BLUE_EYES, ALTERNATIVE]);
  assert.deepEqual(movements.map(event => event.to.sequence), [1, 2], 'confirmation uses the intermediate GPS, not the final shuffled slot');
  assert.deepEqual(sourceEvents, saved, 'filling derived movements must not publish new identity on source events');

  const retained = origin('Veiler', VEILER), firstArrival = {record: null, event: movements[0]}, secondArrival = {record: null, event: movements[1]};
  const origins = new Map([['0:2:0', retained], ['0:2:1', firstArrival], ['0:2:2', secondArrival]]);
  reconcileHandOrigins(origins, final);
  assert.strictEqual(origins.get('0:2:1'), secondArrival, 'Alternative keeps its own second-search animation after moving to final slot1');
  assert.strictEqual(origins.get('0:2:2'), firstArrival, 'Blue-Eyes keeps the first-search animation after moving to final slot2');
  assert.strictEqual(origins.get('0:2:0'), retained);
});

test('received confirmations reveal only their listed arrivals and never identify the shuffled opponent hand', () => {
  const events = [
    move(9, ref(1, 9), ref(2, 1)), move(10, ref(1, 8), ref(2, 2)),
    {id: 11, type: 'confirm', player: 1, count: 2, cards: [
      {at: ref(2, 1), card: {code: BLUE_EYES}},
      {at: ref(2, 2), card: {code: ALTERNATIVE}},
    ]},
    {id: 12, type: 'draw', player: 0, count: 1},
  ];
  // Player1 received that confirmation; player0's current hand stays hidden.
  const final = snapshot({hand: [0, 0, 0, 0], deck: 7}, {hand: [VEILER]});
  const movements = nativeMovementEvents(events, final);
  assert.deepEqual(movements.slice(0, 2).map(event => event.card.code), [BLUE_EYES, ALTERNATIVE]);
  assert.equal(movements[2].type, 'draw');
  assert.ok(!('card' in movements[2]), 'a later ordinary draw was never in the confirmation');
  const oldHidden = origin('unrevealed opponent card', 0);
  const origins = new Map([['0:2:0', oldHidden], ...movements.map(event => [
    `0:2:${event.to.sequence}`, {record: null, event},
  ])]);
  const oldEntries = [...origins];
  reconcileHandOrigins(origins, final);
  assert.deepEqual([...origins], oldEntries, 'historical reveals cannot establish new hidden slot identities after a shuffle');
  assert.deepEqual(final.players[0].zones.hand.map(card => card.code), [0, 0, 0, 0]);
  assert.equal(oldHidden.record.card.code, 0);
});

test('a redacted confirmation cannot recover identity from the final snapshot or other candidates', () => {
  const final = snapshot({hand: [VEILER, ALTERNATIVE, BLUE_EYES], deck: 8});
  const movements = nativeMovementEvents([
    move(9, ref(1, 9), ref(2, 1)), move(10, ref(1, 8), ref(2, 2)),
    {id: 11, type: 'confirm', player: 1, count: 2, cards: []},
  ], final);
  assert.equal(movements.length, 2);
  assert.ok(movements.every(event => !('card' in event)), 'the actor snapshot normally redacts a confirmation sent to the opponent');
});

test('Stars grave recovery follows the recovered card through the subsequent hand shuffle', () => {
  const lion = 70871153, taurus = 84477320;
  const final = snapshot({hand: [VEILER, taurus, ASH], deck: 11});
  const events = [move(8, ref(16, 0), ref(1, 0), lion), move(9, ref(16, 0), ref(2, 2), taurus)];
  const movements = nativeMovementEvents(events, final);
  assert.deepEqual(movements.map(event => [event.fromCount, event.toCount]), [[2, 11], [1, 3]]);
  assert.equal(movements[1].to.sequence, 2, 'the server keeps the native pre-shuffle insertion slot');
  assert.equal(final.players[0].zones.hand.find(card => card.code === taurus).sequence, 1);

  const keptVeiler = origin('Veiler', VEILER), keptAsh = origin('Ash', ASH), recovered = origin('Taurus from grave', taurus);
  const returned = origin('Lion at deck bottom', lion);
  const origins = new Map([['0:2:0', keptVeiler], ['0:2:1', keptAsh], ['0:2:2', recovered], ['0:1:0', returned]]);
  reconcileHandOrigins(origins, final);
  assert.strictEqual(origins.get('0:2:0'), keptVeiler);
  assert.strictEqual(origins.get('0:2:1'), recovered);
  assert.strictEqual(origins.get('0:2:2'), keptAsh, 'the old Ash instance must not fly out as another draw');
  assert.strictEqual(origins.get('0:1:0'), returned, 'hand reconciliation cannot alter another zone');
});

test('known recovery identity remains available even when only the movement carries its card code', () => {
  const recovered = {record: null, event: move(9, ref(16, 0), ref(2, 2), 84477320)};
  const keptAsh = origin('Ash', ASH), keptVeiler = origin('Veiler', VEILER);
  const origins = new Map([['0:2:0', keptVeiler], ['0:2:1', keptAsh], ['0:2:2', recovered]]);
  reconcileHandOrigins(origins, snapshot({hand: [VEILER, 84477320, ASH]}));
  assert.strictEqual(origins.get('0:2:1'), recovered);
  assert.strictEqual(origins.get('0:2:2'), keptAsh);
});

test('an authoritative MOVE identity wins over the reused record during hand reconciliation', () => {
  const keptAsh=origin('Ash',ASH),keptVeiler=origin('Veiler',VEILER),
    recovered={record:{name:'stale prior slot',card:{code:BLUE_EYES}},event:move(9,ref(16,0),ref(2,2),ALTERNATIVE)},
    origins=new Map([['0:2:0',keptVeiler],['0:2:1',keptAsh],['0:2:2',recovered]]),
    final=snapshot({hand:[VEILER,ALTERNATIVE,ASH]}),saved=structuredClone(final);
  reconcileHandOrigins(origins,final);
  assert.strictEqual(origins.get('0:2:1'),recovered,'the recovery follows SetCode, even after its insertion slot shuffles');
  assert.strictEqual(origins.get('0:2:2'),keptAsh);
  assert.deepEqual(final,saved,'presentation reconciliation cannot change authoritative cards');
  assert.equal(recovered.record.card.code,BLUE_EYES,'matching does not rewrite the former record');
});

test('duplicate card codes preserve each distinct existing record exactly once', () => {
  const firstCopy = origin('Blue-Eyes copy A', BLUE_EYES), secondCopy = origin('Blue-Eyes copy B', BLUE_EYES);
  const keptVeiler = origin('Veiler', VEILER), thirdCopy = {record: null, event: move(10, ref(1, 9), ref(2, 3))};
  const origins = new Map([['0:2:0', firstCopy], ['0:2:1', keptVeiler], ['0:2:2', secondCopy], ['0:2:3', thirdCopy]]);
  reconcileHandOrigins(origins, snapshot({hand: [BLUE_EYES, BLUE_EYES, VEILER, BLUE_EYES]}));
  assert.strictEqual(origins.get('0:2:0'), firstCopy, 'prefer the unchanged predicted copy at its own slot');
  assert.strictEqual(origins.get('0:2:1'), secondCopy);
  assert.strictEqual(origins.get('0:2:2'), keptVeiler);
  assert.strictEqual(origins.get('0:2:3'), thirdCopy, 'only the surplus third copy is an arrival');
  assert.equal(new Set(origins.values()).size, 4);
});

test('an opponent draw uses zero-code slots without inferring or copying private identities', () => {
  const final = snapshot({hand: [VEILER]}, {hand: [0, 0, 0, 0], deck: 8});
  const movements = nativeMovementEvents([{id: 20, type: 'draw', player: 1, count: 2}], final);
  assert.deepEqual(movements.map(event => event.from), [ref(1, 9, 1), ref(1, 8, 1)]);
  assert.deepEqual(movements.map(event => event.to), [ref(2, 2, 1), ref(2, 3, 1)]);
  assert.ok(movements.every(event => !('card' in event) && !('code' in event)));
  const own = origin('known owner card', VEILER), hiddenA = origin('hidden A', 0), hiddenB = origin('hidden B', 0);
  const origins = new Map([['0:2:0', own], ['1:2:0', hiddenA], ['1:2:1', hiddenB]]);
  const opponentEntries = [...origins].filter(([key]) => key.startsWith('1:'));
  reconcileHandOrigins(origins, final);
  assert.deepEqual([...origins].filter(([key]) => key.startsWith('1:')), opponentEntries);
  assert.strictEqual(origins.get('1:2:0'), hiddenA);
  assert.strictEqual(origins.get('1:2:1'), hiddenB);
  assert.deepEqual(final.players[1].zones.hand.map(card => card.code), [0, 0, 0, 0]);
});

test('opening draws reconstruct an empty pre-hand rather than redrawing the final five-card hand twice', () => {
  const final = snapshot({hand: [VEILER, ASH, BLUE_EYES, ALTERNATIVE, 46986414], deck: 35});
  const draws = nativeMovementEvents([{id: 1, type: 'draw', player: 0, count: 5}], final);
  assert.equal(draws.length, 5);
  assert.deepEqual(draws.map(event => event.from.sequence), [39, 38, 37, 36, 35]);
  assert.deepEqual(draws.map(event => event.to.sequence), [0, 1, 2, 3, 4]);
  assert.ok(draws.every(event => event.fromCount === 40 && event.toCount === 5));
});
