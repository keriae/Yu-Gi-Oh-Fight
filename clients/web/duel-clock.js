/** Duel clocks display the server's budget; only the server adjudicates timeouts.
 * MDPro3 TimerHandler uses unscaled time, ceil seconds and a remaining-time ring.
 */
import {createClientFrameLoop} from './client-frame-loop.js';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const RING_LENGTH = 2 * Math.PI * 36;

export function duelClockSeconds(milliseconds) {
  return Number.isFinite(milliseconds) ? Math.max(0,Math.ceil(milliseconds / 1000)) : 0;
}

export function duelClockTime(seconds) {
  const value=Number.isFinite(seconds)?Math.max(0,Math.ceil(seconds)):0;
  return `${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
}

export function duelOperationStatus(state, selfId, activity={}) {
  if(state?.status!=='playing')return null;
  const players=state.players||[],player=players.find(player=>player.id===(state.clock?.active_player||state.prompt?.player||activity.actor));
  if(activity.reconnecting)return {player:player?.id||null,label:'正在恢复连接',kind:'paused'};
  if(activity.paused)return {player:player?.id||null,label:'播放已暂停',kind:'paused'};
  if(!player)return {player:null,label:activity.presenting?'正在播放演出':'正在处理对战',kind:'processing'};
  const self=players.find(player=>player.id===selfId)||players[Number(state.board?.viewer_side)===1?1:0],
    side=state.spectator?player.name||player.id:player.id===self?.id?'我方':'对方';
  let text,kind='active';
  if(state.clock?.pause_reason==='resources'){text='正在加载资源';kind='paused';}
  else if(state.clock?.pause_reason==='ai'||activity.aiPaused&&(player.ai||player.cpu)){text='AI 已暂停';kind='paused';}
  else if(state.clock?.pause_reason==='presentation'||activity.presenting){text='等待演出结束';kind='presentation';}
  else if(activity.submitting){text='正在提交操作';kind='submitting';}
  else text=player.ai||player.cpu?'正在思考':'正在操作';
  return {player:player.id,label:`${side}${text}`,kind};
}

/** Pure view calculation deliberately does not consult the system wall clock. */
export function duelClockView(state, elapsedMs = 0, selfId) {
  const clock = state?.clock;
  if (state?.status !== 'playing' || clock?.enabled !== true ||
      !Number.isFinite(clock.limit_seconds) || clock.limit_seconds <= 0 ||
      !clock.remaining_ms || typeof clock.remaining_ms !== 'object') return null;
  const players = state.players || [], self = players.find(player=>player.id === selfId) || players[Number(state.board?.viewer_side)===1?1:0];
  if (!self || players.length !== 2) return null;
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0,elapsedMs) : 0;
  const limitMs = clock.limit_seconds * 1000;
  const entries = [self,players.find(player=>player.id !== self.id)].map((player,index)=>{
    const budget = clock.remaining_ms[player.id];
    if (!Number.isFinite(budget) || budget < 0) return null;
    const active = clock.active_player === player.id && !clock.pause_reason;
    const remaining = Math.max(0,budget - (active ? elapsed : 0));
    const seconds = duelClockSeconds(remaining);
    return {id:player.id,side:index === 0 ? 'near' : 'far',label:index === 0 ? '我方' : '对手',
      active,remaining_ms:remaining,seconds,ratio:Math.max(0,Math.min(1,remaining / limitMs)),
      urgent:active && seconds <= 30,overdue:seconds===0&&clock.enforced===false,pause_reason:clock.pause_reason || null};
  });
  return entries.every(Boolean) ? {entries,active_player:clock.active_player,limit_seconds:clock.limit_seconds} : null;
}

function entryTitle(entry) {
  return `${entry.label}剩余时间：${entry.seconds} 秒${entry.active ? '，正在计时' : entry.pause_reason === 'resources' ? '，资源加载暂停计时' : entry.pause_reason === 'presentation' ? '，演出暂停计时' : entry.pause_reason === 'ai' ? '，AI 暂停计时' : entry.pause_reason === 'submission' ? '，操作提交暂停计时' : entry.pause_reason === 'connection' ? '，连接恢复暂停计时' : '，等待操作'}`;
}

function renderEntry(entry,compact=false) {
  if(compact)return `<div class="native-duel-clock ${entry.side}" data-duel-clock-player="${escapeHTML(entry.id)}" data-active="${entry.active}" data-urgent="${entry.urgent}" role="timer" aria-live="off"><span class="native-duel-operation" data-duel-clock-status role="status" aria-live="polite"></span><strong data-duel-clock-seconds>${duelClockTime(entry.seconds)}</strong><small data-duel-clock-overdue hidden>时间已用尽，可继续操作</small></div>`;
  return `<div class="native-duel-clock ${entry.side}" data-duel-clock-player="${escapeHTML(entry.id)}" data-active="${entry.active}" data-urgent="${entry.urgent}" role="timer" aria-live="off" aria-label="${entryTitle(entry)}" title="${entryTitle(entry)}"><svg class="native-duel-clock-ring" viewBox="0 0 84 84" aria-hidden="true"><circle class="native-duel-clock-track" cx="42" cy="42" r="36"></circle><circle class="native-duel-clock-progress" cx="42" cy="42" r="36" stroke-dasharray="${RING_LENGTH}" stroke-dashoffset="${RING_LENGTH * (1-entry.ratio)}"></circle></svg><div class="native-duel-clock-face"><span data-duel-clock-seconds>${entry.seconds}</span><small>${entry.label}</small></div></div>`;
}

/** The single-field view follows MDPro3's Timer fixture and active responder.
 * Snapshot receipt anchors a monotonic clock; slow frames never add time.
 * isDecisionReady and local activity pause only this user's response display;
 * another player's clock continues from its authoritative sample.
 */
export function mountDuelClock(host, options = {}) {
  const now = options.now || (()=>globalThis.performance.now()),
    document = options.document || host.ownerDocument || globalThis.document,
    layoutHost = host.parentElement || host.parent;
  let state = null, selfId = options.selfId, receivedAt = 0, disposed = false,
    signature = '', acceptedVersion = -1, acceptedSample = -1, terminal = false, visiblePlayer = null,
    measuredAt = 0, decisionElapsed = 0, decisionRunning = false;
  host.classList.add('native-duel-clock-layer');
  host.dataset.single = String(!!options.single);
  host.dataset.compact = String(!!options.compact);
  const paint = () => {
    if (disposed) return;
    const current=now(),activity=options.activity?.()||{},players=state?.players||[],
      responder=players.find(player=>player.id===state?.clock?.active_player),
      ownActive=!state?.spectator && !!responder && (responder.id===selfId ||
        state.prompt?.player===responder.id && state.prompt?.controller===selfId),
      ready=typeof options.isDecisionReady==='function'?!!options.isDecisionReady():true;
    let localPause=null;
    if(ownActive) {
      if(activity.loading)localPause='resources';
      else if(activity.presenting || activity.paused)localPause='presentation';
      else if(activity.submitting)localPause='submission';
      else if(activity.reconnecting)localPause='connection';
      else if(activity.aiPaused && (responder.ai || responder.cpu))localPause='ai';
      else if(!ready)localPause='presentation';
    }
    const running=ownActive && !state.clock.pause_reason && !localPause;
    // Only intervals observed as decision-ready consume the local display.
    // A late completion/ACK must never include the preceding frozen span.
    if(decisionRunning && running)decisionElapsed+=Math.max(0,current-measuredAt);
    measuredAt=Math.max(measuredAt,current);decisionRunning=running;
    let visibleState=state;
    if(localPause) {
      const budget=state.clock.remaining_ms?.[responder.id];
      visibleState={...state,clock:{...state.clock,pause_reason:state.clock.pause_reason || localPause,
        remaining_ms:{...state.clock.remaining_ms,[responder.id]:Math.max(0,budget-decisionElapsed)}}};
    }
    const view = duelClockView(visibleState,ownActive?decisionElapsed:Math.max(0,current-receivedAt),selfId);
    host.hidden = !view;
    if (!view) {if (signature) host.replaceChildren(); signature = ''; return;}
    const nextSignature = view.entries.map(entry=>entry.id).join('\0');
    if (signature !== nextSignature) {
      host.innerHTML = view.entries.map(entry=>renderEntry(entry,options.compact)).join('');
      signature = nextSignature;
    }
    const nodes = [...host.querySelectorAll('[data-duel-clock-player]')];
    if (options.single) {
      // Server-owned presentation and AI pauses clear active_player. The next
      // native prompt can still change responders while the budget is paused.
      visiblePlayer = [view.active_player,state.prompt?.player,visiblePlayer]
        .find(id=>view.entries.some(entry=>entry.id===id)) || view.entries[0].id;
      const anchor = options.position?.();
      if (anchor && Number.isFinite(anchor.normalizedX) && Number.isFinite(anchor.normalizedY)) {
        host.style.setProperty('--duel-timer-x',`${anchor.normalizedX * 100}%`);
        host.style.setProperty('--duel-timer-y',`${anchor.normalizedY * 100}%`);
        layoutHost?.style?.setProperty?.('--duel-field-timer-y',`${anchor.normalizedY * 100}%`);
      }
    }
    for (const entry of view.entries) {
      const node = nodes.find(item=>item.dataset.duelClockPlayer === entry.id);
      if (!node) continue;
      node.hidden = !!options.single && entry.id !== visiblePlayer;
      node.dataset.active = String(entry.active); node.dataset.urgent = String(entry.urgent);
      node.dataset.paused = String(!!entry.pause_reason);
      const number = node.querySelector('[data-duel-clock-seconds]');
      const displayed=options.compact?duelClockTime(entry.seconds):String(entry.seconds);
      if (number && number.textContent !== displayed) number.textContent = displayed;
      if(options.compact){
        const operation=duelOperationStatus(visibleState,selfId,{...activity,actor:visiblePlayer}),label=node.querySelector('[data-duel-clock-status]'),overdue=node.querySelector('[data-duel-clock-overdue]');
        if(label&&label.textContent!==operation?.label)label.textContent=operation?.label||'正在处理对战';
        if(overdue)overdue.hidden=!entry.overdue;
        node.dataset.operation=operation?.kind||'processing';node.dataset.overdue=String(entry.overdue);
      }
      node.querySelector('.native-duel-clock-progress')?.setAttribute('stroke-dashoffset',String(RING_LENGTH*(1-entry.ratio)));
      const title = entryTitle(entry);
      if (node.title !== title) {node.title = title; node.setAttribute('aria-label',title);}
    }
  };
  const loop = createClientFrameLoop(paint,{document,frameLimit:30,
    enabled:()=>!!duelClockView(state,0,selfId),
    requestAnimationFrame:options.requestAnimationFrame,
    cancelAnimationFrame:options.cancelAnimationFrame});
  const update = (next, nextOptions = {}) => {
    if (disposed) return false;
    const roomChanged = next?.id !== state?.id;
    if (roomChanged) {acceptedVersion = acceptedSample = -1; signature = ''; terminal = false; visiblePlayer = null;}
    const clock = next?.clock, version = Number(clock?.version), sample = Number(clock?.sampled_at);
    if (terminal && !roomChanged && next?.status === 'playing') return false;
    if (!roomChanged && next?.status === 'playing' && clock?.enabled &&
        (Number.isFinite(version) && version < acceptedVersion ||
         version === acceptedVersion && Number.isFinite(sample) && sample <= acceptedSample)) {
      // A clock-only acknowledgement can arrive before its native prompt.
      // Reject the repeated budget while accepting its later public context;
      // neither receipt time nor the accepted budget may move back to zero.
      if (Number.isSafeInteger(next.revision) && next.revision >= 0 &&
          (!Number.isSafeInteger(state?.revision) || next.revision >= state.revision))
        state = {...next,players:next.players?.map(player=>({...player})),clock:state.clock};
      if ('selfId' in nextOptions) selfId = nextOptions.selfId;
      paint(); loop.refresh();
      return false;
    }
    // Copy the budget so callers may replace/mutate their state after receipt.
    state = next && {...next,players:next.players?.map(player=>({...player})),
      clock:clock && {...clock,remaining_ms:{...clock.remaining_ms}}};
    if ('selfId' in nextOptions) selfId = nextOptions.selfId;
    receivedAt = now();measuredAt=receivedAt;decisionElapsed=0;decisionRunning=false;
    terminal = next?.status === 'finished';
    acceptedVersion = Number.isFinite(version) ? version : -1;
    acceptedSample = Number.isFinite(sample) ? sample : -1;
    paint(); loop.refresh();
    return true;
  };
  update(options.state);
  return {update,dispose(){
    if (disposed) return;
    disposed = true; loop.dispose(); state = null; host.replaceChildren(); host.hidden = true;
    layoutHost?.style?.removeProperty?.('--duel-field-timer-y');
  }};
}
