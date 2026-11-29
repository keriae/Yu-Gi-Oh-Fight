/** Original client audio, audible playback and a separate recording bus per mode.
 * No microphone permission or network upload is used. audioStream() is borrowed;
 * recorders should clone its tracks (recordReplayVideo already does).
 */
import { NATIVE_CHAIN_SOUNDS } from './native-chain-sounds.js';
import { publicResourceURL } from './resource-cache.js';
const channels = ['bgm', 'se', 'voice'];
const localURL = value => typeof value === 'string' && !value.includes('\\') && /^\/(?!\/)[^\u0000-\u001f]*$/.test(value);
const volumeOf = value => Math.max(0, Math.min(1, Number(value)));

export function createDuelAudio({
  Audio: AudioType = globalThis.Audio,
  AudioContext: ContextType = globalThis.AudioContext || globalThis.webkitAudioContext,
  fetch: fetchResource = globalThis.fetch?.bind(globalThis),
  manifestUrl = '/assets/mac-duel-audio.manifest.json',
  defaultVolumes = {bgm: .5, se: .7, voice: .8},
  onError,
  setTimeout:schedule=globalThis.setTimeout,
} = {}) {
  let context = null, unavailable = false, disposed = false, manifestPromise = null;
  const buses = new Map(), volumes = new Map(), sounds = new Map(), attached = new Set(), links = new WeakMap(), loops = new WeakMap(), epochs = new Map(), channelEpochs = new Map();
  const scopeOf = value => String(value || 'Duel');
  const clipDurations=new Map();
  const channelOf = value => channels.includes(value) ? value : 'se';
  const epochOf = scope => epochs.get(scope) || 0;
  const channelKey = (scope, channel) => JSON.stringify([scope, channel]);
  const channelEpochOf = (scope, channel) => channelEpochs.get(channelKey(scope, channel)) || 0;
  function report(error) { try { onError?.(error); } catch {} }
  function volume(scope, channel) {
    const value = volumes.get(scope)?.[channel] ?? defaultVolumes[channel] ?? 1;
    return Number.isFinite(Number(value)) ? volumeOf(value) : 1;
  }
  function ensureContext() {
    if (context || unavailable || disposed) return context;
    if (!ContextType) { unavailable = true; return null; }
    try { context = new ContextType(); }
    catch (error) { unavailable = true; report(error); }
    return context;
  }
  function bus(scope) {
    if (buses.has(scope)) return buses.get(scope);
    const ctx = ensureContext();
    if (!ctx) return null;
    try {
      const recording = ctx.createMediaStreamDestination(), gains = {};
      for (const channel of channels) {
        const gain = ctx.createGain();
        gain.gain.value = volume(scope, channel);
        gain.connect(ctx.destination);
        gain.connect(recording);
        gains[channel] = gain;
      }
      const result = {recording, gains}; buses.set(scope, result); return result;
    } catch (error) { report(error); return null; }
  }
  /** Route an existing Audio element once; playback still reaches the speakers. */
  function attach(audio, {scope = 'Duel', channel = 'se'} = {}) {
    if (disposed || !audio) return false;
    scope = scopeOf(scope); channel = channelOf(channel);
    const previous = links.get(audio), target = bus(scope);
    if (previous?.scope === scope && previous?.channel === channel && previous.mixed === Boolean(target)) return true;
    try {
      const source = previous?.source || (target ? context.createMediaElementSource(audio) : null);
      if (source && target) {
        source.disconnect(); source.connect(target.gains[channel]); audio.volume = 1;
      } else audio.volume = volume(scope, channel);
      links.set(audio, {source, scope, channel, mixed: Boolean(source && target)});
      attached.add(audio); return true;
    } catch (error) { report(error); return false; }
  }
  /** Set normalized 0..1 volumes for one mode, updating playing elements too. */
  function setVolumes(scope, patch = {}) {
    scope = scopeOf(scope);
    const next = {...volumes.get(scope)};
    for (const channel of channels) if (Number.isFinite(Number(patch[channel])) && patch[channel] !== undefined) next[channel] = volumeOf(patch[channel]);
    volumes.set(scope, next);
    const current = buses.get(scope);
    for (const channel of channels) if (current) current.gains[channel].gain.value = volume(scope, channel);
    for (const audio of attached) {
      const link = links.get(audio);
      if (link.scope === scope && !link.mixed) audio.volume = volume(scope, link.channel);
    }
  }
  /** Call synchronously from the user's play/export/pointer gesture. */
  function resume() {
    const ctx = ensureContext();
    if (!ctx || disposed) return Promise.resolve(false);
    try { return Promise.resolve(ctx.resume()).then(() => true, error => { report(error); return false; }); }
    catch (error) { report(error); return Promise.resolve(false); }
  }
  function preload() {
    if (disposed) return Promise.resolve({});
    if (!manifestPromise) {
      manifestPromise = Promise.resolve().then(() => {
        if (!fetchResource || !localURL(manifestUrl)) throw new Error('原版音频清单不可用');
        return fetchResource(publicResourceURL(manifestUrl));
      }).then(response => {
        if (!response?.ok) throw new Error('原版音频清单读取失败');
        return response.json();
      }).then(manifest => {
        for(const item of manifest?.items||[])if(Number.isFinite(Number(item.duration))&&Number(item.duration)>0)clipDurations.set(item.event,Number(item.duration));
        return Object.fromEntries(Object.entries(manifest?.sounds || {}).filter(([,source]) => localURL(source)));
      })
        .catch(error => { manifestPromise = null; report(error); return {}; });
    }
    return manifestPromise;
  }
  /** Loop markers are seconds, matching HTMLAudio.currentTime and AudioManager.
   * Without a valid marker range, loop retains the browser's full-track loop.
   */
  async function playUrl(source, {scope = 'Duel', channel = 'se', loop = false, loop_start = 0, loop_end, restart = true, isCurrent} = {}) {
    scope = scopeOf(scope); channel = channelOf(channel);
    if (!epochs.has(scope)) epochs.set(scope, 0);
    if (disposed || !AudioType || !localURL(source) || isCurrent?.() === false || volume(scope, channel) === 0) return false;
    source = publicResourceURL(source);
    const key = JSON.stringify([scope, channel, source]), epoch = epochOf(scope), channelEpoch = channelEpochOf(scope, channel);
    let audio = sounds.get(key);
    try {
      if (!audio) {
        audio = new AudioType(source); audio.preload = 'metadata'; sounds.set(key, audio);
        audio.addEventListener?.('error', () => { if (sounds.get(key) === audio) sounds.delete(key); });
        const loopRange = () => {
          const range = loops.get(audio);
          return !disposed && range && range.epoch === epochOf(range.scope) && range.channelEpoch === channelEpochOf(range.scope,range.channel) && range.isCurrent?.() !== false ? range : null;
        };
        audio.addEventListener?.('timeupdate', () => {
          const range = loopRange();
          if (range && audio.currentTime > range.end) audio.currentTime = range.start;
        });
        // A timeupdate may be delayed until the physical end of the clip.
        audio.addEventListener?.('ended', () => {
          const range = loopRange();
          if (!range) return;
          audio.currentTime = range.start;
          try { audio.play()?.catch?.(report); } catch (error) { report(error); }
        });
      }
      const start = Number(loop_start), end = Number(loop_end), segment = Boolean(loop) && Number.isFinite(start) && start >= 0 && Number.isFinite(end) && end > start;
      if (segment) loops.set(audio, {start, end, scope, channel, epoch, channelEpoch, isCurrent}); else loops.delete(audio);
      attach(audio, {scope, channel}); audio.loop = Boolean(loop) && !segment;
      if (restart) audio.currentTime = 0;
      if (disposed || epoch !== epochOf(scope) || channelEpoch !== channelEpochOf(scope,channel) || isCurrent?.() === false) return false;
      await audio.play(); return !disposed && epoch === epochOf(scope) && channelEpoch === channelEpochOf(scope,channel) && isCurrent?.() !== false;
    } catch (error) { report(error); return false; }
  }
  /** Native duel event names, including the near/far LP variants. */
  async function play(name, event, {scope = 'Duel', viewerSide = 0, isCurrent, ...options} = {}) {
    scope = scopeOf(scope);
    if (!epochs.has(scope)) epochs.set(scope, 0);
    const epoch = epochOf(scope), channelEpoch = channelEpochOf(scope,'se');
    if (volume(scope, 'se') === 0) return false;
    const side = Number(viewerSide) === 1 ? 1 : 0;
    if (['damage', 'recover'].includes(name) && event?.player !== undefined && Number(event.player) !== side) name += '-rival';
    const manifest = await preload();
    if(name==='shuffle_hand') {
      // AudioManager.PlayShuffleSE plays the four original move clips, each
      // new clip beginning halfway through the preceding clip's duration.
      let played=false;
      for(let index=1;index<=4;index++) {
        const alias=`shuffle-${index}`;
        if(disposed||epoch!==epochOf(scope)||channelEpoch!==channelEpochOf(scope,'se')||isCurrent?.()===false)return played;
        if(!manifest[alias])continue;
        played=await playUrl(manifest[alias],{...options,scope,channel:'se',isCurrent})||played;
        if(index<4)await new Promise(resolve=>schedule(resolve,(clipDurations.get(alias)||0)*500));
      }
      return played;
    }
    const source=manifest[name]||NATIVE_CHAIN_SOUNDS[name];
    if (disposed || epoch !== epochOf(scope) || channelEpoch !== channelEpochOf(scope,'se') || isCurrent?.() === false || !source) return false;
    return playUrl(source, {...options, scope, channel: 'se', isCurrent});
  }
  function audioStream(scope = 'Replay') { return disposed ? null : bus(scopeOf(scope))?.recording.stream || null; }
  /** Change BGM without cancelling an in-flight SE/voice or the scope epoch. */
  function stopChannel(scope, channel = 'bgm') {
    scope = scopeOf(scope); channel = channelOf(channel);
    channelEpochs.set(channelKey(scope,channel),channelEpochOf(scope,channel)+1);
    for (const audio of attached) {
      const link = links.get(audio);
      if (link.scope !== scope || link.channel !== channel) continue;
      loops.delete(audio); audio.pause(); try { audio.currentTime = 0; } catch {}
    }
  }
  function stop(scope) {
    const scopes = scope === undefined ? new Set([...epochs.keys(), ...volumes.keys(), ...buses.keys(), ...[...attached].map(audio => links.get(audio).scope)]) : new Set([scopeOf(scope)]);
    for (const id of scopes) epochs.set(id, epochOf(id) + 1);
    for (const audio of attached) if (scopes.has(links.get(audio).scope)) { loops.delete(audio); audio.pause(); try { audio.currentTime = 0; } catch {} }
  }
  function dispose() {
    if (disposed) return;
    stop(); disposed = true;
    for (const audio of attached) links.get(audio).source?.disconnect();
    for (const current of buses.values()) {
      for (const gain of Object.values(current.gains)) gain.disconnect();
      current.recording.stream.getTracks?.().forEach(track => track.stop());
    }
    try { context?.close()?.catch?.(() => {}); } catch {}
    sounds.clear(); attached.clear(); buses.clear();
  }
  return {preload, resume, attach, setVolumes, play, playUrl, audioStream, stopChannel, stop, dispose};
}
