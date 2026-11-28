/** Process-boundary checks use synthetic browsers, never a user's browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

async function syntheticBrowser(source, check) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-browser-runner-test-'));
  const script = path.join(directory, 'browser.mjs'), fixture = path.join(directory, 'fixture.html');
  fs.writeFileSync(script, source);
  fs.writeFileSync(fixture, '<html></html>');
  let child, profile;
  const options = {browser: process.execPath, resultId: 'measured', timeout: 5000,
    cleanupReporter() {}, // Synthetic Node children have no native Crashpad.
    spawnBrowser(_browser, args, configuration) {
      profile = args.find(argument => argument.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
      child = spawn(process.execPath, [script, ...args], configuration);
      return child;
    }};
  try {await check({run: overrides => dumpChromiumDOM(fixture, {...options, ...overrides}),
    get child() {return child;}, get profile() {return profile;}});}
  finally {fs.rmSync(directory, {recursive: true, force: true});}
}

test('complete measurements reclaim a stalled browser and its inherited pipes without terminating another process', {timeout: 8000}, async () => {
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
  const unrelatedClosed = once(unrelated, 'close');
  try {
    await syntheticBrowser(`
import {spawn} from 'node:child_process';
spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {stdio: ['ignore', 'inherit', 'inherit']});
process.on('SIGTERM', () => {});
process.stdout.write('<html><body><pre id="measured">[{"width":1280}]');
setTimeout(() => process.stdout.write('</pre></body></html>\\n'), 30);
setInterval(() => {}, 1000);
`, async browser => {
      const output = await browser.run();
      assert.match(output, /<pre id="measured">\[\{"width":1280\}\]<\/pre>/);
      assert.match(output, /<\/html>\s*$/);
      assert.notEqual(browser.child.signalCode, null, 'the completed browser was reclaimed');
      assert.equal(fs.existsSync(browser.profile), false, 'the reclaimed browser profile was removed');
      assert.equal(unrelated.exitCode, null, 'an unrelated process remains alive');
      assert.equal(unrelated.signalCode, null);
    });
  } finally {unrelated.kill(); await unrelatedClosed;}
});

test('graceful browser cleanup never signals a closed process group again', {skip: process.platform === 'win32'}, async () => {
  await syntheticBrowser(`process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n'); setInterval(() => {}, 1000);`, async browser => {
    const signals = [];
    const output = await browser.run({killProcess(pid, value) {
      assert.equal(pid, -browser.child.pid, 'signals target only the detached test-owned group');
      signals.push(value);
      if (value === 'SIGKILL') throw Object.assign(new Error('kill EPERM'), {code: 'EPERM'});
      return process.kill(pid, value);
    }});
    assert.match(output, /<\/html>\s*$/);
    assert.deepEqual(signals, ['SIGTERM'], 'closed pipes make a second signal unnecessary');
    assert.equal(browser.child.signalCode, 'SIGTERM');
    assert.equal(fs.existsSync(browser.profile), false);
  });
});

test('each live browser cleans its owned reporter before signalling its own process group', {skip: process.platform === 'win32'}, async () => {
  for(let invocation=0;invocation<2;invocation++)await syntheticBrowser(`
process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n');
setInterval(() => {}, 1000);
`, async browser => {
    const operations=[];
    const output=await browser.run({
      cleanupReporter(child,isExited,record) {
        assert.equal(child,browser.child);assert.equal(isExited(),false);
        assert.equal(child.exitCode,null);assert.equal(child.signalCode,null);
        operations.push('reporter');record('crashpad:SIGKILL');
      },
      killProcess(pid,value) {
        assert.equal(pid,-browser.child.pid);
        operations.push(value);return process.kill(pid,value);
      },
    });
    assert.match(output,/<\/html>\s*$/);assert.deepEqual(operations,['reporter','SIGTERM']);
    assert.equal(browser.child.stderr.destroyed,true);assert.equal(fs.existsSync(browser.profile),false);
  });
});

test('owned reporter inspection failure remains a failure after its browser closes', {skip: process.platform === 'win32'}, async () => {
  await syntheticBrowser(`
process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n');
setInterval(() => {}, 1000);
`, async browser => {
    const operations=[];
    await assert.rejects(browser.run({
      cleanupReporter(child,isExited,record) {
        assert.equal(child,browser.child);assert.equal(isExited(),false);operations.push('reporter');
        throw new Error('owned reporter inspection failed');
      },
      killProcess(pid,value) {
        assert.equal(pid,-browser.child.pid);operations.push(value);return process.kill(pid,value);
      },
    }),/owned reporter inspection failed/);
    assert.deepEqual(operations,['reporter','SIGTERM']);assert.equal(browser.child.signalCode,'SIGTERM');
    assert.equal(browser.child.stderr.destroyed,true);assert.equal(fs.existsSync(browser.profile),false);
  });
});

test('owned reporter permission refusal passes only after the same browser actually closes', {skip: process.platform === 'win32'}, async () => {
  await syntheticBrowser(`
process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n');
setInterval(() => {}, 1000);
`, async browser => {
    const operations=[];
    const output=await browser.run({
      cleanupReporter(child,isExited,record) {
        assert.equal(child,browser.child);assert.equal(isExited(),false);operations.push('reporter');
        record('crashpad:SIGKILL');record('crashpad:EPERM');
      },
      killProcess(pid,value) {
        assert.equal(pid,-browser.child.pid);operations.push(value);return process.kill(pid,value);
      },
    });
    assert.match(output,/<\/html>\s*$/);assert.deepEqual(operations,['reporter','SIGTERM']);
    assert.equal(browser.child.signalCode,'SIGTERM');assert.equal(browser.child.stdout.destroyed,true);
    assert.equal(browser.child.stderr.destroyed,true);assert.equal(fs.existsSync(browser.profile),false);
  });
});

test('a completed browser can finish its normal exit without receiving a cleanup signal', {skip: process.platform === 'win32'}, async () => {
  await syntheticBrowser(`
process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n');
setTimeout(() => process.exit(0), 150);
`, async browser => {
    const signals=[];
    const output=await browser.run({cleanupReporter(){assert.fail('natural browser closure must not inspect or signal a reporter');},killProcess(pid,value) {
      assert.equal(pid,-browser.child.pid);
      signals.push(value);
      return process.kill(pid,value);
    }});
    assert.match(output,/<\/html>\s*$/);
    assert.equal(browser.child.exitCode,0,'complete measurements allow the same browser to finish normally');
    assert.equal(browser.child.signalCode,null);
    assert.deepEqual(signals,[],'normal teardown must not be interrupted by TERM or KILL');
    assert.equal(browser.child.stdout.destroyed,true);
    assert.equal(fs.existsSync(browser.profile),false);
  });
});

test('an exited browser leader with inherited pipes is never signalled again while its owned helper finishes', {skip: process.platform === 'win32',timeout:8000}, async () => {
  await syntheticBrowser(`
import {spawn} from 'node:child_process';
const helper=spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.send('ready'); setTimeout(() => process.exit(0), 750);"], {stdio:['ignore','inherit','inherit','ipc']});
helper.once('message', () => process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n'));
setInterval(() => {}, 1000);
`, async browser => {
    const signals=[];let exitedBeforeClose=false;
    const output=await browser.run({killProcess(pid,value) {
      assert.equal(pid,-browser.child.pid,'the live leader identifies only our detached test group');
      signals.push(value);
      if(value==='SIGKILL')throw Object.assign(new Error('kill EPERM after leader exit'),{code:'EPERM'});
      browser.child.once('exit',()=>{exitedBeforeClose=!browser.child.stdout.destroyed;});
      return process.kill(pid,value);
    }});
    assert.match(output,/<\/html>\s*$/);assert.equal(exitedBeforeClose,true,'leader exit precedes inherited-pipe close');
    assert.deepEqual(signals,['SIGTERM'],'no reused or unowned group may be probed or killed after leader exit');
    assert.equal(browser.child.signalCode,'SIGTERM');assert.equal(fs.existsSync(browser.profile),false);
  });
});

test('late inherited-pipe closure succeeds without signalling an exited browser leader', {skip: process.platform === 'win32',timeout:8000}, async () => {
  await syntheticBrowser(`
import {spawn} from 'node:child_process';
const helper=spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.send('ready'); setTimeout(() => process.exit(0), 2000);"], {stdio:['ignore','inherit','inherit','ipc']});
helper.once('message', () => process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n'));
setInterval(() => {}, 1000);
`, async browser => {
    const signals=[];let exitedBeforeClose=false;
    const output=await browser.run({killProcess(pid,value) {
      assert.equal(pid,-browser.child.pid,'only the live test-owned group may be signalled');
      signals.push(value);
      assert.equal(value,'SIGTERM','leader exit must prevent any escalation while its helper finishes');
      browser.child.once('exit',()=>{exitedBeforeClose=!browser.child.stdout.destroyed;});
      return process.kill(pid,value);
    }});
    assert.match(output,/<\/html>\s*$/);
    assert.equal(exitedBeforeClose,true,'the delayed helper retains pipes after leader exit');
    assert.deepEqual(signals,['SIGTERM']);
    assert.equal(browser.child.signalCode,'SIGTERM');
    assert.equal(browser.child.stdout.destroyed,true,'successful cleanup requires actual pipe closure');
    assert.equal(fs.existsSync(browser.profile),false);
  });
});

test('a refused cleanup signal passes measurements only after the same owned browser closes', {skip: process.platform === 'win32',timeout:8000}, async () => {
  await syntheticBrowser(`
process.on('SIGTERM', () => {});
process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n');
setTimeout(() => process.exit(0), 650);
setInterval(() => {}, 1000);
`, async browser => {
    const signals=[];
    const output=await browser.run({killProcess(pid,value) {
      assert.equal(pid,-browser.child.pid);
      signals.push(value);
      if(value==='SIGKILL')throw Object.assign(new Error('kill EPERM during group teardown'),{code:'EPERM'});
      return process.kill(pid,value);
    }});
    assert.match(output,/<\/html>\s*$/);
    assert.deepEqual(signals,['SIGTERM','SIGKILL']);
    assert.equal(browser.child.exitCode,0,'successful cleanup is established by this browser exiting');
    assert.equal(browser.child.stdout.destroyed,true,'inherited output pipes have closed');
    assert.equal(fs.existsSync(browser.profile),false);
  });
});

for(const {name,source,errorPattern} of [
  {name:'valid measurements',source:`process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre></body></html>\\n');`,errorPattern:/did not close its output pipes.*EPERM/},
  {name:'invalid page measurements',source:`process.stdout.write('<html><body><pre id="measured"></pre></body></html>\\n');`,errorPattern:/without valid measurements[\s\S]*cleanup failed[\s\S]*EPERM/},
  {name:'an incomplete page',source:`process.stdout.write('<html>');`,errorPattern:/before the layout deadline[\s\S]*cleanup failed[\s\S]*EPERM/},
]) test(`a denied cleanup cannot silently pass ${name} or hide its measurement failure`, {skip: process.platform === 'win32',timeout:8000}, async () => {
  await syntheticBrowser(`${source}\nsetInterval(() => {}, 1000);`, async browser => {
    const signals=[];let reporterAttempts=0;
    try {
      await assert.rejects(browser.run({timeout:300,cleanupReporter(child,isExited,record) {
        assert.equal(child,browser.child);assert.equal(isExited(),false);reporterAttempts++;
        record('crashpad:SIGKILL');record('crashpad:EPERM');
      },killProcess(pid,value) {
        assert.equal(pid,-browser.child.pid);
        signals.push(value);
        throw Object.assign(new Error('kill EPERM'),{code:'EPERM'});
      }}),error=>{
        assert.match(error.message,errorPattern);
        const line=error.message.split('\n').find(line=>line.startsWith('Chromium lifecycle: '));
        assert.ok(line,'cleanup failures retain scoped lifecycle evidence');
        const details=JSON.parse(line.slice('Chromium lifecycle: '.length));
        assert.equal(details.exitCode,null);assert.equal(details.signalCode,null);
        assert.deepEqual(details.stdout,{ended:false,destroyed:false});
        assert.deepEqual(details.stderr,{ended:false,destroyed:false});
        assert.ok(details.events.some(event=>event.event==='SIGTERM'));
        assert.ok(details.events.some(event=>event.event==='EPERM'));
        assert.equal(details.events.filter(event=>event.event==='crashpad:EPERM').length,1);
        assert.ok(details.events.every((event,index)=>Number.isFinite(event.ms)&&event.ms>=0&&(!index||event.ms>=details.events[index-1].ms)));
        assert.equal(/pid|test-profile|test-fixture|[/\\]/i.test(line),false,'lifecycle diagnostics contain no process IDs or paths');
        return true;
      });
      assert.deepEqual(signals,['SIGTERM'],'a denied group is never signalled again or targeted by raw PID');
      assert.equal(reporterAttempts,1,'a refused reporter is inspected only once without retries or fallback signals');
      assert.equal(browser.child.exitCode,null,'the denial cannot count as browser closure');
      assert.equal(browser.child.signalCode,null);
      assert.equal(fs.existsSync(browser.profile),false);
    } finally {
      // The synthetic process is deliberately kept alive to verify rejection;
      // reclaim exactly the child created by this test, never another browser.
      if(browser.child.exitCode===null && browser.child.signalCode===null) {
        const closed=once(browser.child,'close');
        process.kill(-browser.child.pid,'SIGKILL');
        await closed;
      }
    }
  });
});

test('an exited browser cannot pass using truncated DOM even when measurement JSON is present', async () => {
  await syntheticBrowser(`process.stdout.write('<html><body><pre id="measured">[{"width":1280}]</pre>');`, async browser => {
    await assert.rejects(browser.run(), /closed without complete measured DOM/);
    assert.equal(fs.existsSync(browser.profile), false);
  });
});

test('complete DOM without measurements preserves page-script failures', async () => {
  await syntheticBrowser(`process.stdout.write('<html><body><pre id="measured"></pre></body></html>\\n'); setInterval(() => {}, 1000);`, async browser => {
    await assert.rejects(browser.run(), /without valid measurements/);
    assert.equal(fs.existsSync(browser.profile), false);
    assert.notEqual(browser.child.signalCode, null);
  });
});

test('the layout deadline fails and reclaims a browser that never completes its page', async () => {
  await syntheticBrowser(`process.on('SIGTERM', () => {}); process.stdout.write('<html>'); setInterval(() => {}, 1000);`, async browser => {
    await assert.rejects(browser.run({timeout: 300}), /before the layout deadline/);
    assert.equal(fs.existsSync(browser.profile), false);
    assert.notEqual(browser.child.signalCode, null);
  });
});
