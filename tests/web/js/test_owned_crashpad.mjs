import test from 'node:test';
import assert from 'node:assert/strict';
import {closeOwnedCrashpad} from './helpers/owned-crashpad.mjs';

const browser={pid:410,exitCode:null,signalCode:null},fd=(pid,endpoint,command='chrome_crashpad_handler')=>
  `p${pid}\nc${command}\nf2\ntunix\nn->${endpoint}\n`,
  identity=(pid,group=pid,birth='Wed Nov 18 12:00:00 2026',parent=410)=>`${pid} ${parent} ${group} ${birth} /Applications/Google Chrome.app/chrome_crashpad_handler\n`;
function check(overrides={}) {
  const signals=[],events=[];let identityReads=0,exited=false,reads=0;
  closeOwnedCrashpad(browser,()=>exited,event=>events.push(event),{
    platform:'darwin',
    read(command,args){
      reads++;
      if(command==='ps'){identityReads++;const selected=args[args.indexOf('-p')+1];return overrides.identity?.(identityReads,Number(selected))??
        (overrides.monitor?identity(Number(selected),421,undefined,selected==='421'?410:1):identity(420));}
      const selected=args[args.indexOf('-p')+1];
      if(args.includes('-p')&&selected==='410')return fd(410,'0xabc','Google');
      if(args.includes('-p')){if(overrides.exitDuringCheck)exited=true;return fd(420,overrides.changedEndpoint?'0xdef':'0xabc');}
      return overrides.list??fd(420,'0xabc')+fd(430,'0xdef');
    },
    kill(pid,signal){signals.push([pid,signal]);if(overrides.denied)throw Object.assign(new Error('denied'),{code:'EPERM'});},
  });
  return {signals,events,reads};
}

test('only a freshly verified Crashpad process sharing the owned stderr endpoint can be signalled',()=>{
  assert.deepEqual(check().signals,[[420,'SIGKILL']]);
  assert.deepEqual(check({list:fd(420,'0xdef')}).signals,[],'another browser reporter is unrelated');
  assert.deepEqual(check({list:fd(420,'0xabc','other-program')}).signals,[],'the endpoint alone cannot identify the reporter executable');
  assert.deepEqual(check({identity:()=>identity(420,999)}).signals,[[420,'SIGKILL']],'private endpoint ownership never authorizes signalling another process group');
  assert.deepEqual(check({monitor:true}).signals,[[420,'SIGKILL']],'an orphan reporter is owned even after its setsid intermediate exits');
  assert.deepEqual(check({identity:()=>identity(420).replace('/chrome_crashpad_handler','/other-handler')}).signals,[],'the complete native executable must match');
  assert.deepEqual(check({identity:()=>identity(420,420,undefined,999)}).signals,[],'a different browser parent cannot establish ownership');
});

test('reporter PID reuse, changed endpoints and parent exit revoke the captured ownership proof',()=>{
  assert.deepEqual(check({identity:count=>identity(420,420,count===1?'Wed Nov 18 12:00:00 2026':'Wed Nov 18 12:00:01 2026')}).signals,[]);
  assert.deepEqual(check({identity:count=>count===1?identity(420):''}).signals,[],'a disappeared process must not receive a remembered PID signal');
  assert.deepEqual(check({identity:count=>identity(420,count===1?420:999)}).signals,[],'changed process metadata revokes the proof');
  assert.deepEqual(check({changedEndpoint:true}).signals,[]);
  assert.deepEqual(check({exitDuringCheck:true}).signals,[]);
});

test('an already exited browser and other platforms cannot inspect reporter processes',()=>{
  for(const [child,platform] of [[{...browser,exitCode:0},'darwin'],[browser,'linux']]) {
    closeOwnedCrashpad(child,()=>false,()=>{}, {platform,read(){assert.fail('unowned metadata must not be read');},kill(){assert.fail('unowned groups must not be signalled');}});
  }
});

test('a refused verified reporter signal is recorded once without retrying or signalling its former group',()=>{
  const result=check({denied:true});assert.deepEqual(result.signals,[[420,'SIGKILL']]);
  assert.deepEqual(result.events,['crashpad:SIGKILL','crashpad:EPERM']);
  assert.deepEqual(check({denied:true,list:fd(420,'0xabc')+fd(420,'0xabc')}).signals,[[420,'SIGKILL']],
    'duplicate descriptor metadata cannot retry the same PID');
});
