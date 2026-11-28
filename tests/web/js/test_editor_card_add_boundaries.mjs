/** Exercise real editor gestures while catalog metadata is still loading. */
import test from 'node:test';
import {assert, copy, deferred, flushMicrotasks, harness} from './helpers/client-harness.mjs';

const whiteDragon = {code:89631139, name:'青眼白龙', type:17, alias:0, limit:3};
const alternateDragon = {...whiteDragon, code:89631140, alias:89631139};

function editor(main=[], extra=[], side=[]) {
  const h=harness();
  h.S.route='editor';
  h.S.editor={name:'Catalog boundary',main:[...main],extra:[...extra],side:[...side],dirty:false};
  h.S.editorPart='main';
  h.S.cards.clear();
  return h;
}

function delayedCards(h, pending) {
  h.override('api', async path => {
    const cards=await pending.promise;
    return path.startsWith('/api/cards/') ? cards[0] : {cards};
  });
}

test('middle-clicking an unloaded side card duplicates it into the same region', async () => {
  const h=editor([],[],[whiteDragon.code]),pending=deferred(),button=h.node('cold-side-card');
  delayedCards(h,pending);
  button.dataset={part:'side',removeCard:'0'};
  h.queryLists.set('#editor-deck [data-remove-card]',[button]);
  h.context.bindEditorCards();
  await button.dispatch('auxclick',{button:1});
  assert.equal(h.S.editorPart,'main','a card gesture does not change the pool target');
  pending.resolve([whiteDragon]);
  await flushMicrotasks();
  assert.deepEqual(copy(h.S.editor.main),[]);
  assert.deepEqual(copy(h.S.editor.side),[whiteDragon.code,whiteDragon.code]);
});

test('an unloaded card keeps its requested target when the pool target changes', async () => {
  const h=editor(),pending=deferred();
  delayedCards(h,pending);
  h.S.editorPart='side';
  const adding=h.context.addCard(whiteDragon.code);
  h.S.editorPart='main';
  pending.resolve([whiteDragon]);
  await adding;
  assert.deepEqual(copy(h.S.editor.main),[]);
  assert.deepEqual(copy(h.S.editor.side),[whiteDragon.code]);
});

test('leaving the editor cancels an unloaded card addition before it mutates the retained draft', async () => {
  const h=editor(),pending=deferred(),draft=h.S.editor;
  delayedCards(h,pending);
  const adding=h.context.addCard(whiteDragon.code);
  h.S.route='home';
  pending.resolve([whiteDragon]);
  await adding;
  assert.deepEqual(copy(draft.main),[]);
  assert.equal(draft.dirty,false);
  assert.equal(h.S.cards.has(whiteDragon.code),false);
});

test('cold alternate artwork still counts toward the same three-copy limit', async () => {
  const h=editor([alternateDragon.code,alternateDragon.code,alternateDragon.code]);
  h.S.cards.set(whiteDragon.code,whiteDragon);
  h.override('api',async () => ({cards:[alternateDragon]}));
  await h.context.addCard(whiteDragon.code);
  assert.deepEqual(copy(h.S.editor.main),Array(3).fill(alternateDragon.code));
  assert.equal(h.S.editor.dirty,false);
  assert.match(h.messages.at(-1),/禁限张数/);
});

test('tokens cannot enter either main or side construction from search results', () => {
  const token={code:176393,name:'核成衍生物',type:16401,alias:0,limit:3};
  for(const part of ['main','side']) {
    const h=editor();
    h.S.editorPart=part;
    h.S.cards.set(token.code,token);
    h.context.addCard(token.code);
    assert.deepEqual(copy(h.S.editor[part]),[],part);
    assert.equal(h.S.editor.dirty,false,part);
    assert.match(h.messages.at(-1),/衍生物/);
  }
});

test('failed metadata loading keeps the draft intact and a later gesture can retry', async () => {
  const h=editor();
  let calls=0;
  h.override('api',async path => {
    if(++calls===1) throw new Error('catalog offline');
    return path.startsWith('/api/cards/') ? whiteDragon : {cards:[whiteDragon]};
  });
  await h.context.addCard(whiteDragon.code);
  assert.deepEqual(copy(h.S.editor.main),[]);
  assert.equal(h.S.editor.dirty,false);
  assert.equal(h.messages.at(-1),'catalog offline');
  await h.context.addCard(whiteDragon.code);
  assert.deepEqual(copy(h.S.editor.main),[whiteDragon.code]);
});
