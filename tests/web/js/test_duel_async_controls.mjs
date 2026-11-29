import test from 'node:test';
import {assert,copy,deferred,harness,settleDuelUI} from './helpers/client-harness.mjs';

test('a failed AI control from a departed duel cannot show its error in the next account',async()=>{
  const h=harness(),reply=deferred();
  h.S.duel.ai_status={autoplay:true,paused:false,route:'builtin'};
  h.override('api',async()=>reply.promise);
  h.bindDuelActions();
  const pending=h.node('[data-ai-pause]').click();
  h.switchAccount('B');
  reply.reject(new Error('the departed duel could not pause AI'));
  await pending;await settleDuelUI();
  assert.equal(h.S.route,'home');assert.equal(h.S.user.id,'B');
  assert.deepEqual(h.messages,[]);
});

test('a failed current AI control still reports its error and restores the authoritative pause state',async()=>{
  const h=harness();
  h.S.duel.ai_status={autoplay:true,paused:false,route:'builtin'};
  h.override('api',async()=>{throw new Error('the current duel could not pause AI');});
  await assert.rejects(h.setDuelAIPaused(true),/current duel could not pause AI/);
  assert.equal(h.S.aiPaused,false);assert.equal(h.S.duel.ai_status.paused,false);
});

for(const latestPaused of [true,false])test(`a superseded AI control failure cannot report an error after paused=${latestPaused} succeeds`,async()=>{
  const h=harness(),first=deferred(),second=deferred();let calls=0;
  h.S.duel.ai_status={autoplay:true,paused:!latestPaused,route:'builtin'};
  h.S.aiPaused=!latestPaused;
  const base=copy(h.S.duel);
  h.override('driveAI',()=>{});
  h.override('api',async()=>++calls===1?first.promise:second.promise);
  const older=h.context.run(()=>h.setDuelAIPaused(!latestPaused));
  const newer=h.context.run(()=>h.setDuelAIPaused(latestPaused));
  second.resolve({...base,revision:2,ai_status:{...base.ai_status,paused:latestPaused}});
  await newer;
  first.reject(new Error('the superseded AI control failed'));
  await older;await settleDuelUI();
  assert.equal(h.S.aiPaused,latestPaused);assert.equal(h.S.duel.ai_status.paused,latestPaused);
  assert.deepEqual(h.messages,[]);
});

test('a superseded AI control failure cannot roll back a newer optimistic pause while it is pending',async()=>{
  const h=harness(),first=deferred(),second=deferred();let calls=0;
  h.S.duel.ai_status={autoplay:true,paused:false,route:'builtin'};
  h.S.aiPaused=false;
  const base=copy(h.S.duel);
  h.override('api',async()=>++calls===1?first.promise:second.promise);
  const older=h.context.run(()=>h.setDuelAIPaused(false));
  const newer=h.context.run(()=>h.setDuelAIPaused(true));
  assert.equal(h.S.aiPaused,true);
  first.reject(new Error('the superseded resume failed'));
  await older;await settleDuelUI();
  const pendingPaused=h.S.aiPaused,pendingMessages=[...h.messages];
  second.resolve({...base,revision:2,ai_status:{...base.ai_status,paused:true}});
  await newer;await settleDuelUI();
  assert.equal(pendingPaused,true);assert.deepEqual(pendingMessages,[]);
  assert.equal(h.S.aiPaused,true);assert.equal(h.S.duel.ai_status.paused,true);
});

test('a failed newest control reports and restores state while a pending older success remains authoritative',async()=>{
  const h=harness(),first=deferred(),second=deferred();let calls=0;
  h.S.duel.ai_status={autoplay:true,paused:true,route:'builtin'};
  h.S.aiPaused=true;
  const base=copy(h.S.duel);
  h.override('driveAI',()=>{});
  h.override('api',async()=>++calls===1?first.promise:second.promise);
  const older=h.context.run(()=>h.setDuelAIPaused(false));
  const newer=h.context.run(()=>h.setDuelAIPaused(false));
  assert.equal(h.S.aiPaused,false);
  second.reject(new Error('the newest resume failed'));
  await newer;await settleDuelUI();
  const restoredPaused=h.S.aiPaused,currentMessages=[...h.messages];
  first.resolve({...base,revision:2,ai_status:{...base.ai_status,paused:false}});
  await older;await settleDuelUI();
  assert.equal(restoredPaused,true);assert.deepEqual(currentMessages,['the newest resume failed']);
  assert.equal(h.S.duel.revision,2);assert.equal(h.S.duel.ai_status.paused,false);assert.equal(h.S.aiPaused,false);
});

for(const latestPaused of [true,false])test(`an older AI control reply cannot replace the authoritative paused=${latestPaused} state`,async()=>{
  const h=harness(),first=deferred(),second=deferred(),calls=[];
  let driven=0;
  h.S.duel.ai_status={autoplay:true,paused:latestPaused,route:'builtin'};
  h.S.aiPaused=latestPaused;
  const base=copy(h.S.duel);
  h.override('driveAI',()=>driven++);
  h.override('api',async(_path,_method,body)=>{
    calls.push(copy(body));return calls.length===1?first.promise:second.promise;
  });
  const older=h.setDuelAIPaused(!latestPaused),newer=h.setDuelAIPaused(latestPaused);
  second.resolve({...base,revision:3,ai_status:{...base.ai_status,paused:latestPaused}});
  await newer;await settleDuelUI();
  first.resolve({...base,revision:2,ai_status:{...base.ai_status,paused:!latestPaused}});
  await older;await settleDuelUI();
  assert.equal(h.S.duel.revision,3);
  assert.equal(h.S.duel.ai_status.paused,latestPaused);
  assert.equal(h.S.aiPaused,latestPaused);
  assert.equal(driven,latestPaused?0:1,'only the current resume may start automatic decisions');
});

test('a manual takeover superseded by resume cannot submit its old selection to an active AI',async()=>{
  const h=harness(),pause=deferred(),resume=deferred(),calls=[];
  h.S.duel.players[0].ai=true;h.S.duel.prompt.player='A';
  h.S.duel.ai_routes={A:'builtin'};
  h.S.duel.ai_status={autoplay:true,paused:false,route:'builtin'};
  const base=copy(h.S.duel);
  h.override('driveAI',()=>{});
  h.override('api',async(path,_method,body)=>{
    calls.push({path,body:copy(body)});
    if(path.endsWith('/respond'))return {...base,revision:4,prompt:null};
    return body.paused?pause.promise:resume.promise;
  });
  const selection=h.submitActions(['legal']);await settleDuelUI();
  const continued=h.setDuelAIPaused(false);
  resume.resolve({...base,revision:3,ai_status:{...base.ai_status,paused:false}});
  await continued;
  pause.resolve({...base,revision:2,ai_status:{...base.ai_status,paused:true}});
  await assert.rejects(selection,/AI.*继续|暂停/);
  assert.equal(h.S.duel.revision,3);assert.equal(h.S.aiPaused,false);
  assert.deepEqual(calls.map(call=>call.path),['/api/duels/room-A/ai-control','/api/duels/room-A/ai-control']);
  assert.equal(h.S.actionSubmitting,false);
});

test('an optimistic pause cannot unlock a manual response before a server pause is confirmed',async()=>{
  const h=harness(),pauses=[deferred(),deferred()],calls=[];
  h.S.duel.players[0].ai=true;h.S.duel.prompt.player='A';
  h.S.duel.ai_routes={A:'builtin'};
  h.S.duel.ai_status={autoplay:true,paused:false,route:'builtin'};
  const base=copy(h.S.duel);
  h.override('api',async(path,_method,body)=>{
    calls.push({path,body:copy(body)});
    return path.endsWith('/ai-control')?pauses[calls.length-1].promise:{...base,revision:3,prompt:null,ai_status:{...base.ai_status,paused:true}};
  });
  const pending=h.setDuelAIPaused(true);
  assert.equal(h.S.aiPaused,true);assert.equal(h.S.duel.ai_status.paused,false);
  const selection=h.submitActions(['legal']);await settleDuelUI();
  assert.ok(calls.every(call=>call.path.endsWith('/ai-control')));
  assert.equal(h.S.actionSubmitting,true);
  pauses[1].resolve({...base,revision:2,ai_status:{...base.ai_status,paused:true}});
  await selection;
  pauses[0].resolve({...base,ai_status:{...base.ai_status,paused:true}});await pending;
  assert.deepEqual(calls.at(-1).body,{prompt_id:'p1',action_ids:['legal'],revision:2});
  assert.equal(calls.filter(call=>call.path.endsWith('/respond')).length,1);
  assert.equal(h.S.actionSubmitting,false);
});
