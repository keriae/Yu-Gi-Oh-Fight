/** Read real Chromium layout output and reclaim only this invocation's process tree. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {closeOwnedCrashpad} from './owned-crashpad.mjs';

export function findChromium() {
  const browser = [process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ].find(value => value && fs.existsSync(value));
  if (!browser) throw new Error('Set CHROME_BIN to Chromium/Chrome for real layout regressions.');
  return browser;
}

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function reclaimBrowser(child, closed, isClosed, isExited, killProcess, record, cleanupReporter) {
  if (!child.pid || isClosed()) return;
  // Complete --dump-dom output can precede Chrome's normal exit by a frame.
  // Let this same owned process close naturally before interrupting teardown.
  const finished = await Promise.race([closed.then(() => true), delay(200).then(() => false)]);
  if (finished) return;
  let ownershipFailure;
  if(!isClosed() && !isExited()) {
    // Crashpad can leave the browser group and retain stderr. Verify its
    // private socket and process identity before a group signal loses the
    // live browser ownership proof. Inspection exceptions still require safe
    // group cleanup and remain failures. Refused reporter signals are recorded
    // once; success still requires this browser's pipes to actually close.
    try {cleanupReporter(child,isExited,record);}
    catch(error){ownershipFailure=error;}
  }
  let signalFailure;
  if (process.platform === 'win32') {
    if(!isExited()) {
      record('taskkill');
      const taskkill = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {stdio: 'ignore'});
      await new Promise(resolve => {taskkill.once('close', resolve); taskkill.once('error', resolve);});
    }
  } else {
    let canSignal = true;
    const signal = value => {
      if (!canSignal || isClosed() || isExited()) return;
      record(value);
      try {killProcess(-child.pid, value);} catch (error) {
        if (!['ESRCH', 'EPERM'].includes(error.code)) throw error;
        // The kernel can finish detached-group teardown before Node delivers
        // exit/close. A refused group signal is not proof of ownership: never
        // retry it or fall back to a raw PID. Only our child's close event can
        // confirm that the browser and its inherited output pipes are gone.
        canSignal = false;
        signalFailure = error;
        record(error.code);
      }
    };
    signal('SIGTERM');
    const completed = await Promise.race([closed.then(() => true), delay(400).then(() => false)]);
    // The browser may exit before helpers close inherited output pipes.
    // Once the detached leader exits, its ID no longer establishes group
    // ownership. Do not probe or signal that ID while inherited pipes finish.
    if (!completed) signal('SIGKILL');
  }
  // Helpers can close inherited pipes after their leader has exited. Allow a
  // bounded teardown tail without relaxing the process-ownership guards above.
  const recovered = await Promise.race([closed.then(() => true), delay(3000).then(() => false)]);
  const pipeFailure = !recovered ? new Error('The test-owned Chromium process tree did not close its output pipes.' +
    (signalFailure ? ` Its group signal was refused (${signalFailure.code}).` : ''), {cause: signalFailure}) : null;
  if(ownershipFailure && pipeFailure)throw new AggregateError([ownershipFailure,pipeFailure],
    `${ownershipFailure.message}\n${pipeFailure.message}`);
  if(ownershipFailure || pipeFailure)throw ownershipFailure || pipeFailure;
}

export async function dumpChromiumDOM(fixture, {
  resultId, windowSize = '1280,720', timeout = 25000, maxBuffer = 8 * 1024 * 1024,
  signal, browser = findChromium(), spawnBrowser = spawn,
  killProcess = (pid, value) => process.kill(pid, value),
  cleanupReporter = closeOwnedCrashpad,
} = {}) {
  if (!/^[a-z][a-z0-9-]*$/i.test(resultId || '')) throw new Error('A measured result element ID is required.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-chromium-layout-'));
  const args = ['--headless=new', '--disable-gpu', '--disable-extensions', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`,
    `--window-size=${windowSize}`, '--allow-file-access-from-files', '--dump-dom', pathToFileURL(fixture).href];
  const anonymous = value => String(value).replaceAll(profile, '<test-profile>')
    .replaceAll(path.dirname(fixture), '<test-fixture>').replaceAll(process.cwd(), '.')
    .replaceAll(os.homedir(), '<home>');
  let child;
  const started = performance.now(), lifecycle = [];
  // Keep observations in memory so diagnostics do not delay Chrome teardown.
  // Only a failed cleanup serializes them; no IDs, paths or page data enter it.
  const record = event => lifecycle.push({event, ms: Math.round((performance.now() - started) * 1000) / 1000});
  try {child = spawnBrowser(browser, args, {detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe']});}
  catch (error) {fs.rmSync(profile, {recursive: true, force: true}); throw new Error(anonymous(error.message));}
  let didClose = false, didExit = false;
  child.once('spawn', () => record('spawn'));
  child.once('exit', () => {didExit = true; record('exit');});
  const closed = new Promise(resolve => child.once('close', () => {didClose = true; record('close'); resolve();}));
  for (const [name, stream] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
    stream.once('end', () => record(`${name}:end`));
    stream.once('close', () => record(`${name}:close`));
  }
  let output = '', diagnostics = '', timer, abort;
  const result = new Promise((resolve, reject) => {
    const fail = message => reject(new Error(anonymous(`${message}${diagnostics ? '\n' + diagnostics : ''}`)));
    timer = setTimeout(() => fail('Chromium did not return complete measured DOM before the layout deadline.'), timeout);
    abort = () => fail('The Chromium layout test was aborted.');
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, {once: true});
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {diagnostics = (diagnostics + chunk).slice(-4096);});
    child.once('error', error => fail(`Chromium could not start: ${error.message}`));
    child.once('close', code => fail(`Chromium closed without complete measured DOM (exit ${code}).`));
    child.stdout.on('data', chunk => {
      output += chunk;
      if (Buffer.byteLength(output) > maxBuffer) {fail('Chromium layout output exceeded its buffer limit.'); return;}
      if (!/<\/html>\s*$/i.test(output.slice(-128))) return;
      record('dom');
      const measurement = output.match(new RegExp(`<pre\\b[^>]*\\bid=["']${resultId}["'][^>]*>(.*?)<\\/pre>`, 's'));
      try {
        const values = JSON.parse(measurement?.[1] || '');
        if (!Array.isArray(values) || !values.length) throw new Error('empty measurement');
      } catch {
        fail(`Chromium returned complete DOM without valid measurements in #${resultId}.`);
        return;
      }
      // Chrome can finish --dump-dom yet stall in its teardown watchdog. Its
      // complete measurements are authoritative; reclaim our tree explicitly.
      resolve(output);
    });
  });
  let measurementError;
  try {return await result;}
  catch (error) {measurementError = error; throw error;}
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    try {await reclaimBrowser(child, closed, () => didClose,
      () => didExit || child.exitCode != null || child.signalCode != null, killProcess, record, cleanupReporter);}
    catch (error) {
      const details = {events: lifecycle, exitCode: child.exitCode, signalCode: child.signalCode,
        stdout: {ended: child.stdout.readableEnded, destroyed: child.stdout.destroyed},
        stderr: {ended: child.stderr.readableEnded, destroyed: child.stderr.destroyed}},
        cleanupError = new Error(`${anonymous(error.message)}\nChromium lifecycle: ${JSON.stringify(details)}`, {cause: error});
      if (!measurementError) throw cleanupError;
      throw new AggregateError([measurementError, cleanupError],
        `${measurementError.message}\nChromium cleanup failed: ${cleanupError.message}`);
    }
    finally {fs.rmSync(profile, {recursive: true, force: true});}
  }
}
