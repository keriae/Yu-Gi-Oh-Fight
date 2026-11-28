/** The viewing seat owns its UI; an AI controller may drive either seat. */
export function duelViewingPlayer(state, userId) {
  return state?.players?.find(player=>player.id===userId)
    || (state?.mode==='ai-vs-ai' && !state.spectator
      ? state.players?.find(player=>player.id===state.primary_player) : null)
    || state?.players?.[Number(state.board?.viewer_side)===1?1:0] || null;
}

function promptPlayer(state) {
  return state?.players?.find(player=>player.id===state.prompt?.player) || null;
}

function isAI(state, player) {
  const human=state.primary_player || state.players?.find(candidate=>!candidate.ai && !candidate.cpu)?.id || state.players?.[0]?.id;
  return !!player && (!!player.ai || !!player.cpu || state.mode==='cpu' && player.id!==human);
}

export function duelOpponentAI(state, userId) {
  const player=promptPlayer(state);
  return isAI(state,player) && (state.spectator || player.id!==duelViewingPlayer(state,userId)?.id);
}

export function duelOwnAI(state, userId) {
  const player=promptPlayer(state);
  return !state?.spectator && isAI(state,player) && player.id===duelViewingPlayer(state,userId)?.id;
}

export function duelVisibleAINote(state, userId, note={}) {
  return duelOwnAI(state,userId) && note.player===state.prompt.player && note.promptId===state.prompt.id
    ? String(note.text || '') : '';
}

/** Describe the input gate even in untimed duels and during animations. */
export function duelActivityStatus(state, userId, activity={}) {
  if(!state)return null;
  if(state.status!=='playing')return {label:state.status==='error'?'对局已中断':'对局已结束',kind:'finished',side:'none',player:null};
  const player=promptPlayer(state) || state.players?.find(player=>player.id===state.clock?.active_player),
    self=duelViewingPlayer(state,userId),side=player?player.id===self?.id?'near':'far':'none',
    prefix=player?state.spectator?`${player.name || player.id} · `:side==='near'?'我方':'对手':'';
  const result=(label,kind)=>({label,kind,side,player:player?.id || null});
  if(activity.reconnecting)return result('正在恢复连接 · 暂不能操作','reconnecting');
  if(activity.paused)return result('播放已暂停','paused');
  if(activity.confirming)return result(state.spectator?'正在确认卡片':'我方正在确认卡片','confirmation');
  if(activity.loading)return result('正在载入场地','processing');
  if(activity.presenting || state.clock?.pause_reason==='presentation')return result(`${prefix}等待演出结束`,'presentation');
  if(activity.submitting)return result(`${state.spectator?'':'我方'}正在提交操作`,'submitting');
  if(!player)return result('正在处理对战','processing');
  if(isAI(state,player) && (activity.aiPaused || activity.aiError || state.ai_status?.paused || state.ai_status?.error || state.clock?.pause_reason==='ai')) {
    return result(side==='near' && !state.spectator?`${prefix}可手动操作 · AI 已暂停`:`${prefix}AI 已暂停`,'paused');
  }
  return result(`${prefix}${isAI(state,player)?'正在思考':'正在操作'}`,'active');
}
