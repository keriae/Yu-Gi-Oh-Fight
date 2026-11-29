/** Duel overlays use CSS client coordinates at the input boundary and logical
 * stage coordinates for layout. Device pixels never enter pointer math. */
export function measureDuelViewport(host) {
  const rect = host?.getBoundingClientRect?.() || {};
  const cssWidth = Number(rect.width) || Number(host?.clientWidth) || 1;
  const cssHeight =
    Number(rect.height) || Number(host?.clientHeight) || (cssWidth * 9) / 16;
  const width = Number(host?.clientWidth) || cssWidth;
  const height = Number(host?.clientHeight) || cssHeight;
  const devicePixelRatio =
    Number(
      host?.ownerDocument?.defaultView?.devicePixelRatio ??
        globalThis.window?.devicePixelRatio,
    ) || 1;
  return {
    width,
    height,
    cssWidth,
    cssHeight,
    left: Number(rect.left) || 0,
    top: Number(rect.top) || 0,
    scaleX: cssWidth / width,
    scaleY: cssHeight / height,
    devicePixelRatio,
    dpr: Math.max(1, Math.min(2, devicePixelRatio)),
  };
}
export function duelClientPoint(viewport, clientX, clientY) {
  return {
    x: (clientX - viewport.left) / viewport.scaleX,
    y: (clientY - viewport.top) / viewport.scaleY,
  };
}
/** FightClient.FitClientViewport keeps the old rule popup canvas at 1920x1080,
 * caps its physical scale against the main design canvas, then centers it. */
export function duelPopupScale(viewport) {
  const dpr = viewport.devicePixelRatio || viewport.dpr || 1;
  const rootScale = Math.min(viewport.scaleX, viewport.scaleY) * dpr;
  const popupFit = Math.min(
    (viewport.cssWidth * dpr) / 1920,
    (viewport.cssHeight * dpr) / 1080,
  );
  return Math.min(popupFit, Math.max(1, rootScale)) / rootScale;
}
/** MDPro3 SelectChain handleFlag 3/4 keeps a non-cancelable card picker,
 * including a sole mandatory effect. It asks which effect to activate rather
 * than whether to activate, then preserves the normal card confirmation. */
export function nativeDuelForcedChain(prompt) {
  return Number(prompt?.kind)===16 && !!(prompt.forced || (prompt.actions||[]).some(action=>action.forced));
}
export function nativeDuelPromptTitle(prompt, fallback) {
  const title=fallback || prompt?.title || '请选择卡片';
  if(!nativeDuelForcedChain(prompt))return title;
  const required='必发效果：请选择效果发动。';
  if(title.includes(required))return title;
  if(/请选择效果发动。$/.test(title))return title.replace(/请选择效果发动。$/,required);
  if(/是否(?:连锁|发动(?:效果)?)[？?]$/.test(title))return title.replace(/是否(?:连锁|发动(?:效果)?)[？?]$/,required);
  return !prompt?.title || title==='选择连锁效果' ? required : `${title} · ${required}`;
}
/** PopupDuelSelectCard owns a selection and a separate confirmation even
 * when only one card may be chosen. EffectYn uses this picker too; ordinary
 * Yes/No and rule options stay immediate.
 * DuelMessage auto-responds to a sole mandatory SelectCard candidate; keep
 * that existing direct-response path separate from a multi-candidate picker. */
export function nativeCardSelectionPrompt(prompt) {
  if(!prompt || ![12,15,16,20,21,22,23,25,26,142,144].includes(Number(prompt.kind)))return false;
  const candidates=(prompt.actions||[]).filter(action=>action.card && !['pass','cancel','no'].includes(action.kind));
  if(!candidates.length)return Number(prompt.kind)===26 && prompt.finishable===true;
  return !(Number(prompt.kind)===15 && Number(prompt.min)===1 && candidates.length===1 && !prompt.ordered);
}
/** AnnounceCard searches the complete legal declaration set before opening
 * PopupDuelSelectCard. A result click selects; only confirmation responds.
 * MatchWithSearchOptions accepts a regex and falls back to a literal query. */
export function nativeDuelAnnouncementChoices(prompt, query='') {
  const keyword=String(query).normalize('NFKC'),literal=keyword.toLocaleLowerCase();
  let pattern;
  try {if(keyword)pattern=new RegExp(keyword,'i');}catch {}
  const matches=(prompt?.actions||[]).filter(action=>{
    if(!action.card?.code)return false;
    const texts=[action.card.name,action.label,action.search_text].filter(Boolean).map(value=>String(value).normalize('NFKC'));
    return !keyword || String(action.card.code)===keyword || texts.some(value=>pattern?.test(value)||value.toLocaleLowerCase().includes(literal));
  });
  const order=action=>{
    const card=action.card,type=Number(card.type)||0;
    return [(card.name||action.label)===String(query)?0:1,type&7,type&0x58020f0,-(Number(card.level)||0),-(Number(card.atk)||0),Number(card.attribute)||0,Number(card.race)||0,Number(action.category??card.category)||0,Number(card.code)||0];
  };
  matches.sort((left,right)=>{
    const a=order(left),b=order(right);
    for(let index=0;index<a.length;index++)if(a[index]!==b[index])return a[index]-b[index];
    return 0;
  });
  return matches.slice(0,matches.length>49?40:49);
}
/** QUERY_COUNTERS uses native ushort type/count pairs packed in uint32. Keep
 * the insertion order used by GameCard.RefreshLabel's first counter badge. */
export function nativeDuelCardCounters(card) {
  return (card?.counters||[]).map(value=>({type:Number(value)&0xffff,count:Number(value)>>>16})).filter(counter=>counter.count>0);
}
/** DuelMessage defaults to FieldSelect when every candidate (including sum
 * mandatory materials) is on the field. An overlay's low location bits still
 * name its host zone, so test the untouched 0x80 flag before treating it as a
 * field card. Counter prompts use this same field selection path. */
export function nativeDuelFieldSelectionPrompt(prompt) {
  if(!prompt || ![15,20,22,23,26].includes(Number(prompt.kind)))return false;
  const candidates=nativeDuelCardChoices(prompt).filter(action=>!['pass','cancel','no'].includes(action.kind));
  const cards=[...candidates.map(action=>action.card),...(prompt.mandatory||[])];
  // Enumerable.All is true for an empty optional SelectCard list. Its
  // native field confirmation must still be able to return zero cards.
  if(!cards.length)return Number(prompt.kind)===15 && Number(prompt.min)===0 || Number(prompt.kind)===26 && prompt.finishable===true;
  return cards.length>0 && cards.every(card=>card && Number.isInteger(card.location) && !(card.location&0x80) && !!(card.location&0x0c));
}
/** OcgCore.FieldSelectRefresh sends exact sums at their threshold and other
 * field selections at fieldMax. Below that maximum, a valid partial selection
 * remains available for explicit confirmation. Popup pickers stay separate. */
export function nativeDuelFieldSelectionComplete(prompt,ids=[]) {
  if(!nativeDuelFieldSelectionPrompt(prompt) || !nativeDuelSelectionStatus(prompt,ids).valid)return false;
  if(Number(prompt.kind)===23)return prompt.exact!==false;
  return ids.length>=Number(prompt.max??1);
}
export function nativeDuelCardKey(action) {
  const card=action?.card;
  // ReadGPS's fourth byte is the material index for an overlay location.
  // Different copies under one host must not share a chain effect picker.
  return card ? [card.player,card.location,card.sequence,card.code,...(Number(card.location)&0x80?[card.value]:[])].join(':') : '';
}
/** SelectIdleCmd gives pendulum activation its own SetPendulum button and
 * distinguishes PenSummon from SpSummon using GameCard.InPendulumZoneIf. */
export function nativeDuelCommandKind(action, {cardState,masterRule=5}={}) {
  if(action.command_kind==='set_pendulum')return 'set_pendulum';
  if(action.kind==='special') {
    const card=action.card,state=cardState?.(card)||card,position=state?.position,
      sequences=Number(masterRule)>3?[0,4]:[6,7];
    if(Number(card?.location)===8 && sequences.includes(Number(card.sequence)) &&
        (Number(card.type)&0x1000000) && Number.isInteger(position) && !(position&10))return 'pendulum';
  }
  return action.kind;
}
/** GameCard.CreateButtons sorts the native ButtonType enum after merging
 * responses of the same type. The untouched action atlas supplies the glyphs. */
export function nativeDuelCommandGroups(actions=[], {cardState,masterRule=5}={}) {
  const slots={activate:3,set_pendulum:4,attack:5,position:6,special:8,summon:9,pendulum:10,set_spell:11,set:12},groups=new Map();
  for(const action of actions) {
    const kind=nativeDuelCommandKind(action,{cardState,masterRule}),position=cardState?.(action.card)?.position??action.card?.position,
      slot=kind==='position' && (Number(position)&3)?7:slots[kind];
    const key=slot??kind;
    if(!groups.has(key))groups.set(key,{slot:slot??13,actions:[]});
    groups.get(key).actions.push(action);
  }
  return [...groups.values()].sort((a,b)=>a.slot-b.slot);
}
export function nativeDuelCommandGlyph(slot) {
  const crops=[[18,305,62,52],[109,323,71,25],[203,319,75,29],[301,308,74,57],
    [24,208,52,64],[116,212,56,56],[216,203,52,69],[302,217,70,43],
    [19,116,62,56],[118,111,56,61],[203,111,74,76],[312,107,52,69],[14,25,70,43]];
  const [x,y,width,height]=crops[slot]||crops[0],scale=56/Math.max(width,height);
  return `--action-glyph-width:${width*scale}px;--action-glyph-height:${height*scale}px;--action-glyph-size:${384*scale}px;--action-glyph-x:${-x*scale}px;--action-glyph-y:${-(384-y-height)*scale}px`;
}
/** Native SelectChain first chooses one card. Multiple effects on that card
 * become an effect option popup only after the card is confirmed. */
export function nativeDuelCardChoices(prompt) {
  const actions=prompt?.actions||[];
  // MDPro3 presents the next-material group first. Keep the core's second
  // group as explicitly marked undo operations, so an unfinishable prompt
  // containing only prior materials still has a legal response in the Web UI.
  if(Number(prompt?.kind)===26)return actions.filter(action=>action.card && !['pass','cancel','no'].includes(action.kind));
  if(Number(prompt?.kind)!==16)return nativeCardSelectionPrompt(prompt)?actions.filter(action=>!['pass','cancel','no'].includes(action.kind)):actions;
  const seen=new Set();
  return actions.filter(action=>{
    if(!action.card || ['pass','cancel'].includes(action.kind))return false;
    const key=nativeDuelCardKey(action);
    if(seen.has(key))return false;
    seen.add(key);return true;
  });
}
function nativeMaterialValues(pair) {
  let first=Number(pair?.[0]),second=Number(pair?.[1]??0);
  if(!Number.isSafeInteger(first)||!Number.isSafeInteger(second)||first<0||second<0)return null;
  if(first<=0)first=second;if(first<=0)return null;if(!second)second=first;
  return first===second?[first]:[Math.min(first,second),Math.max(first,second)];
}
// SelectPlace exposes both controllers' views of the shared extra monster
// zones. The two references to one physical slot count as a single choice.
function nativeDuelZoneSelectionKey(action) {
  const {player,location,sequence}=action;
  if([player,location,sequence].every(Number.isInteger)) {
    if(location===4 && [5,6].includes(sequence))
      return `extra:${player===1?11-sequence:sequence}`;
    return `${player}:${location}:${sequence}`;
  }
  // Older model inputs can carry only the wire mask. Normalize its shared
  // slots too; absent metadata must never merge unrelated candidate IDs.
  if(Number.isInteger(action.mask)) {
    let mask=action.mask;
    for(const [first,second] of [[5,22],[6,21]]) {
      const pair=(1<<first)|(1<<second);
      if(mask&pair)mask|=pair;
    }
    return `mask:${mask>>>0}`;
  }
  return `action:${String(action.id)}`;
}
/** CheckSelectableInSum dims a candidate unless it can join a complete exact
 * combination. Track every candidate occurring in a reachable count/total,
 * including packed alternative values and mandatory/selected materials.
 * At the same count/total, a union of candidate bits preserves all witnesses:
 * each future continuation is legal for every path represented by that state. */
export function nativeDuelSelectableActionIds(prompt,ids=[]) {
  const actions=prompt?.actions||[];
  if([18,24].includes(Number(prompt?.kind))) {
    const selected=new Set(ids.map(String)),occupied=new Set(actions.filter(action=>selected.has(String(action.id)) && action.kind!=='cancel').map(nativeDuelZoneSelectionKey));
    return actions.filter(action=>selected.has(String(action.id)) || action.kind==='cancel' || !occupied.has(nativeDuelZoneSelectionKey(action))).map(action=>action.id);
  }
  if(Number(prompt?.kind)===26)return actions.map(action=>action.id);
  if(Number(prompt?.kind)===22) {
    const counts=new Map();for(const id of ids)counts.set(String(id),(counts.get(String(id))||0)+1);
    return actions.filter(action=>action.kind==='cancel' || ids.length<Number(prompt.max) &&
      (counts.get(String(action.id))||0)<Number(action.capacity??Infinity)).map(action=>action.id);
  }
  // PopupDuelSelectCard keeps selected cards removable at fieldMax and dims
  // the remaining cards. Single-card pickers still allow replacing a choice.
  if(Number(prompt?.max)>1 && !prompt.ordered && ids.length>=Number(prompt.max)) {
    const selected=new Set(ids.map(String));
    return actions.filter(action=>selected.has(String(action.id)) || ['pass','cancel','no'].includes(action.kind)).map(action=>action.id);
  }
  if(Number(prompt?.kind)!==23 || prompt.exact===false)return actions.map(action=>action.id);
  const selectedIds=new Set(ids.map(String)),ordinary=actions.filter(action=>!['pass','cancel','no'].includes(action.kind)),
    selected=ordinary.filter(action=>selectedIds.has(String(action.id))),optional=ordinary.filter(action=>!selectedIds.has(String(action.id))),
    allowed=new Set(actions.filter(action=>selectedIds.has(String(action.id)) || ['pass','cancel','no'].includes(action.kind)).map(action=>String(action.id))),
    required=[...(prompt.mandatory||[]).map(card=>nativeMaterialValues(card.values)),...selected.map(action=>nativeMaterialValues(action.values||action.card?.values))],
    eligible=optional.map(action=>({action,values:nativeMaterialValues(action.values||action.card?.values)})).filter(item=>item.values),
    candidates=eligible.map(item=>item.values),wireTarget=Number(prompt.target),target=wireTarget|0,
    min=Math.max(0,Number(prompt.min??1)),max=Math.min(ordinary.length,Number(prompt.max??1),63-(prompt.mandatory||[]).length);
  const result=()=>actions.filter(action=>allowed.has(String(action.id))).map(action=>action.id);
  // A zero-level optional card cannot contribute to an exact native sum, but
  // the other candidates may still complete it. Required zeroes remain invalid.
  if(!Number.isSafeInteger(wireTarget)||wireTarget<-0x80000000||wireTarget>0xffffffff||target<=0||!Number.isInteger(min)||!Number.isInteger(max)||min>max||selected.length>max||required.some(pair=>!pair))return result();
  // Scaling by the common divisor keeps fixed 32-bit values sparse as well
  // as the ordinary level/link sums; no target-sized bitset is allocated.
  const gcd=(a,b)=>{while(b){const rest=a%b;a=b;b=rest;}return a;};
  let divisor=0;for(const pair of [...required,...candidates])for(const value of pair)divisor=gcd(divisor,value);
  if(!divisor || target%divisor)return result();
  const goal=target/divisor,forced=required.map(pair=>pair.map(value=>value/divisor)),values=candidates.map(pair=>pair.map(value=>value/divisor));
  let totals=new Set([0]);
  for(const pair of forced){const next=new Set();for(const total of totals)for(const value of pair)if(total+value<=goal)next.add(total+value);totals=next;if(!totals.size)return result();}
  const bounds=values.map((_,index)=>{
    const suffix=values.slice(index),low=suffix.map(pair=>pair[0]).sort((a,b)=>a-b),high=suffix.map(pair=>pair.at(-1)).sort((a,b)=>b-a),
      minimum=[0],maximum=[0];
    for(const value of low)minimum.push(minimum.at(-1)+value);for(const value of high)maximum.push(maximum.at(-1)+value);
    return {minimum,maximum};
  });
  bounds.push({minimum:[0],maximum:[0]});
  const viable=(count,total,index)=>{
    const {minimum,maximum}=bounds[index],needed=Math.max(0,min-count),available=Math.min(max-count,maximum.length-1);
    return count<=max && needed<minimum.length && total+minimum[needed]<=goal && total+maximum[available]>=goal;
  };
  let states=Array.from({length:max+1},()=>new Map());
  for(const total of totals)if(viable(selected.length,total,0))states[selected.length].set(total,0n);
  for(let index=0;index<values.length;index++) {
    const next=Array.from({length:max+1},()=>new Map()),bit=1n<<BigInt(index);
    const put=(count,total,mask)=>{if(viable(count,total,index+1))next[count].set(total,(next[count].get(total)||0n)|mask);};
    for(let count=selected.length;count<=max;count++)for(const [total,mask] of states[count]) {
      put(count,total,mask);
      if(count<max)for(const value of values[index])if(total+value<=goal)put(count+1,total+value,mask|bit);
    }
    states=next;
  }
  let mask=0n;for(let count=min;count<=max;count++) {
    // select_sum_check1's single material acc + 0xffff uses signed int32.
    // A large singleton can overflow even though its mathematical sum fits.
    if(count+(prompt.mandatory||[]).length===1 && target>0x7fff0000)continue;
    mask|=states[count].get(goal)||0n;
  }
  for(let index=0;index<eligible.length;index++)if(mask&(1n<<BigInt(index)))allowed.add(String(eligible[index].action.id));
  return result();
}
/** The same public values used by protocol.Prompt.encode: a card's count
 * alone cannot validate a tribute, alternative-value sum or counter split. */
export function nativeDuelSelectionStatus(prompt,ids=[]) {
  const byId=new Map((prompt?.actions||[]).map(action=>[String(action.id),action]));
  const selected=ids.map(id=>byId.get(String(id))),count=ids.length,
    kind=Number(prompt?.kind),packetLimit=[15,20,23,26].includes(kind)?63-(kind===23?(prompt.mandatory||[]).length:0):[21,25].includes(kind)?64:Infinity,
    countValid=count>=Number(prompt?.min??1) && count<=Math.min(Number(prompt?.max??1),packetLimit),
    duplicate=Number(prompt?.kind)!==22 && new Set(ids.map(String)).size!==count;
  if(selected.some(action=>action?.kind==='cancel'))return {valid:count===1,countValid:count===1,detail:'取消选择',reason:count===1?'':'取消操作不能和其他选择一起提交。'};
  let valid=countValid && selected.every(Boolean) && !duplicate,detail='',reason='';
  if(!valid)reason=kind===26?'请选择一张素材，或点击已选素材撤回。':`${nativeSelectionQuantity(Number(prompt?.min??1),Number(prompt?.max??1),[18,24].includes(kind)?'个区域':'张')}。`;
  if([18,24].includes(kind)) {
    if(selected.every(Boolean) && new Set(selected.map(nativeDuelZoneSelectionKey)).size!==count) {
      valid=false;reason='同一额外怪兽区不能重复选择。';
    }
  }else if(Number(prompt?.kind)===20) {
    const total=selected.reduce((sum,action)=>sum+Number(action?.release_value??1),0),target=Number(prompt.tribute_min??prompt.min??1);
    detail=`解放值 ${total} / ${target}`;
    if(total<target){valid=false;reason=`解放值至少需要 ${target}。`;}
  }else if(Number(prompt?.kind)===22) {
    detail=`取除指示物 ${count} / ${Number(prompt.max)||0}`;
    if(!countValid)reason=`请恰好取除 ${Number(prompt.max)||0} 个指示物。`;
    const counts=new Map();for(const id of ids)counts.set(String(id),(counts.get(String(id))||0)+1);
    for(const [id,quantity] of counts){const capacity=Number(byId.get(id)?.capacity??Infinity);if(quantity>capacity){valid=false;reason=`此卡片最多可取除 ${capacity} 个指示物。`;break;}}
  }else if(Number(prompt?.kind)===23) {
    const raw=[...(prompt.mandatory||[]).map(card=>card.values),...selected.map(action=>action?.values||action?.card?.values)],values=[];
    let malformed=false;
    for(const pair of raw){
      let first=Number(pair?.[0]),second=Number(pair?.[1]??0);
      if(!Number.isSafeInteger(first)||!Number.isSafeInteger(second)||first<0||second<0){malformed=true;break;}
      if(prompt.exact===false) {if(!second)second=first;}
      else {if(first<=0)first=second;if(first<=0){malformed=true;break;}if(!second)second=first;}
      values.push([Math.min(first,second),Math.max(first,second)]);
    }
    const unsignedLow=values.reduce((sum,pair)=>sum+pair[0],0),unsignedHigh=values.reduce((sum,pair)=>sum+pair[1],0),
      low=prompt.exact===false?unsignedLow|0:unsignedLow,high=prompt.exact===false?unsignedHigh|0:unsignedHigh,
      wireTarget=Number(prompt.target),target=wireTarget|0;
    detail=`素材总值 ${low===high?low:`${low}–${high}`} / ${target}`;
    let matches=false;
    // Snapshots expose signed int32 targets; older wire fixtures may retain
    // their uint32 representation. Both must use the same native comparison.
    if(!malformed && Number.isSafeInteger(wireTarget) && wireTarget>=-0x80000000 && wireTarget<=0xffffffff) {
      if(prompt.exact===false)matches=values.length ? high>=target && ((low-Math.min(...values.map(pair=>pair[0])))|0)<target : target<=0 && target>-0x7fffffff;
      else if(values.length && target>0 && !(values.length===1&&target>0x7fff0000) && low<=target && high>=target) {
        // Packed alternatives differ by at most ushort values. Subtracting
        // the minimum total avoids a huge bitset for a fixed 32-bit value.
        const offset=target-low,mask=(1n<<BigInt(offset+1))-1n;let bits=1n;
        for(const pair of values){const difference=pair[1]-pair[0];if(difference<=offset)bits=(bits|(bits<<BigInt(difference)))&mask;}
        matches=(bits&(1n<<BigInt(offset)))!==0n;
      }
    }
    if(!matches){valid=false;reason=malformed?'素材数值无法读取。':prompt.exact===false?`素材组合需要达到 ${target}，且不能包含多余素材。`:`素材总值需要恰好达到 ${target}。`;}
  }
  return {valid,countValid,detail,reason};
}
function nativeSelectionQuantity(min,max,unit='张') {
  if(min===max)return `恰好选择 ${max} ${unit}`;
  if(min===0)return `最多选择 ${max} ${unit}`;
  return `选择 ${min}–${max} ${unit}`;
}
/** Keep HINT_SELECTMSG intact; response limits describe counts, never the
 * identities of A/B materials. SelectUnselect's raw min/max can constrain a
 * role-specific substep while prior materials include earlier roles. MDPro3
 * therefore selects one card per response and lets the core decide finish. */
export function nativeDuelSelectionSummary(prompt,ids=[]) {
  const kind=Number(prompt?.kind),status=nativeDuelSelectionStatus(prompt,ids),
    min=Number(prompt?.min??1),max=Number(prompt?.max??1),
    mandatory=kind===23?(prompt.mandatory||[]).length:0;
  let requirement='',progress='',detail=status.detail;
  if(kind===26) {
    const selected=new Set(ids.map(String)),count=(prompt.actions||[]).filter(action=>action.card && (action.selected===true || selected.has(String(action.id)))).length;
    requirement='逐张选择素材';
    progress=`已选 ${count} 张`;
    detail=prompt.finishable===true && !ids.length?'可完成选择':'每次选择一张素材';
  }else if(kind===20) {
    requirement=`解放值至少 ${Number(prompt.tribute_min??min)} · 最多 ${max} 张`;
    progress=`已选 ${ids.length} 张`;
  }else if(kind===22) {
    requirement=`恰好取除 ${max} 个指示物`;
    detail='';progress=status.detail;
  }else if(kind===23) {
    const count=nativeSelectionQuantity(min+mandatory,max+mandatory,'张素材'),target=Number(prompt.target)|0;
    requirement=`${count} · 总值${prompt.exact===false?'至少':'恰好'} ${target}${mandatory?`（含固定 ${mandatory} 张）`:''}`;
    progress=`已选 ${ids.length+mandatory} 张`;
  }else if([15,21,25].includes(kind)) {
    requirement=prompt.ordered?`排列 ${max} 张卡片`:nativeSelectionQuantity(min,max);
    progress=`已选 ${ids.length} 张`;
  }
  return {requirement,progress,detail,reason:status.reason};
}
const clamp = (value, minimum, maximum) =>
  Math.max(minimum, Math.min(maximum, value));
const popupHistory=new WeakMap();
const textMeasuringContexts=new WeakMap();
const popupEase='cubic-bezier(.25,.46,.45,.94)';
/** Capture the old native window before app.js switches to the return tab.
 * The actual response controls remain in the live panel; the inert snapshot
 * only preserves PopupDuel.FieldView's authored 100 ms downward travel. */
function slideDuelPopupSnapshot(panel, fieldView=false) {
  const previous=popupHistory.get(panel);
  if(!previous || !panel.cloneNode || !panel.animate || !panel.parentElement)return;
  let ghost;
  try {
    ghost=panel.cloneNode(true);ghost.dataset.popupGhost='true';ghost.setAttribute('aria-hidden','true');ghost.inert=true;
    ghost.style.pointerEvents='none';
    if(fieldView)ghost.querySelector('[data-view-field]')?.remove();
    // The snapshot is purely visual. Apart from inert/pointer blocking,
    // disable its controls and remove all engine-response hooks. FieldView's
    // attribute remains only to preserve the native tab's CSS geometry.
    for(const control of ghost.querySelectorAll('button, input, select, textarea')) {
      control.style.opacity=control.disabled?'.65':'1';control.disabled=true;control.tabIndex=-1;
      for(const name of ['data-action-id','data-open-context-choice','data-confirm-card','data-submit-actions','data-cancel-actions','data-skip-duel-action','data-reset-actions','data-close-duel-actions','data-close-duel-phase','data-close-duel-context','data-finish-confirmation','data-ai-pause','data-ai-retry'])control.removeAttribute(name);
    }
    panel.parentElement.appendChild(ghost);
    const commands=panel.dataset.nativeCommandRow==='true',distance=previous.viewport.height-previous.top+(fieldView?0:65*previous.popupScale),
      motion=ghost.animate(commands?[{opacity:1},{opacity:0}]:[{translate:'0 0'},{translate:`0 ${distance}px`}],{duration:100,easing:popupEase,fill:'forwards'});
    if(commands)for(const button of ghost.querySelectorAll('.native-card-command'))
      button.animate?.([{scale:'1'},{scale:'0'}],{duration:100,easing:popupEase,fill:'forwards'});
    motion.onfinish=motion.oncancel=()=>ghost.remove();
  }catch {
    // Animation availability must never prevent the authoritative response.
    ghost?.remove?.();
  }
}
export function animateDuelPopupFieldView(panel, hidden=true) {
  if(hidden)slideDuelPopupSnapshot(panel,true);
}
/** Close visual rule windows without waiting before an engine response. */
export function animateDuelPopupClose(panel) {
  if(!panel || panel.hidden || panel.dataset?.nativeCommandRow!=='true' && !['cards','options','yes-no','position','phase'].includes(panel.dataset?.nativePrompt))return false;
  slideDuelPopupSnapshot(panel);
  const previous=popupHistory.get(panel);
  if(previous)popupHistory.set(panel,{...previous,signature:null});
  return true;
}
function measuredTextWidth(panel,text,size=24,weight=700) {
  const doc=panel.ownerDocument;
  let context=doc && textMeasuringContexts.get(doc);
  if(!context && doc?.createElement){context=doc.createElement('canvas')?.getContext?.('2d');if(context)textMeasuringContexts.set(doc,context);}
  if(!context)return Array.from(String(text)).reduce((sum,char)=>sum+(char.charCodeAt(0)>255?size:size*.55),0);
  const family=doc.defaultView?.getComputedStyle?.(panel.querySelector?.('h3')||panel)?.fontFamily||'FightClientBody,sans-serif';
  context.font=`${weight} ${size}px ${family}`;return context.measureText(String(text)).width;
}
function singleCardPopupWidth(panel,width) {
  const title=panel.querySelector?.('h3')?.textContent||'',paragraphs=title.split('\n');
  if(paragraphs.length>1) {
    const required=Math.ceil(measuredTextWidth(panel,paragraphs.at(-1)))+68;
    if(required<=500)width=Math.max(width,required);
  }
  // The desktop keeps punctuation with its preceding paragraph. Native
  // line-break:strict handles CJK punctuation; widen short trailing lines.
  for(let candidate=Math.ceil(width/4)*4;candidate<=500;candidate+=4) {
    let fits=true;
    for(const paragraph of paragraphs) {
      let line='';
      for(const char of Array.from(paragraph)) {
        if(line && measuredTextWidth(panel,line+char)>candidate-64){if(/^[\p{P}\s]+$/u.test(line))fits=false;line='';}
        line+=char;
      }
      if(/^[\p{P}\s]+$/u.test(line) && paragraph.trim())fits=false;
    }
    if(fits)return candidate;
  }
  return width;
}
const overlap = (a, b) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
function logicalRect(element, viewport) {
  const r = element?.getBoundingClientRect?.();
  if (!r || !r.width || !r.height || element.hidden) return null;
  const p = duelClientPoint(viewport, r.left, r.top);
  return {
    left: p.x,
    top: p.y,
    right: p.x + r.width / viewport.scaleX,
    bottom: p.y + r.height / viewport.scaleY,
  };
}
/** The native HUD and the rule popup use different canvas scales. Dock the
 * status beside their measured rectangles, rather than a fixed popup y. */
function aiPopupDock(safe, width, height, obstacles, popupScale, minimumHeight) {
  const gap=Math.max(8,12*popupScale),columns=[safe.right-width];
  for(const obstacle of obstacles)columns.push(obstacle.left-width-gap,obstacle.right+gap);
  columns.push(safe.left);
  const candidates=[],seen=new Set();
  for(const value of columns) {
    const left=clamp(value,safe.left,Math.max(safe.left,safe.right-width)),key=Math.round(left*100);
    if(seen.has(key))continue;
    seen.add(key);
    const blocked=obstacles.filter(rect=>left<rect.right+gap && left+width>rect.left-gap)
      .map(rect=>({top:Math.max(safe.top,rect.top-gap),bottom:Math.min(safe.bottom,rect.bottom+gap)}))
      .filter(rect=>rect.bottom>rect.top).sort((a,b)=>a.top-b.top);
    const spaces=[];let top=safe.top;
    for(const rect of blocked) {
      if(rect.top>top)spaces.push({top,bottom:rect.top});
      top=Math.max(top,rect.bottom);
    }
    if(top<safe.bottom)spaces.push({top,bottom:safe.bottom});
    for(const space of spaces) {
      const available=space.bottom-space.top;
      if(available<Math.min(height,minimumHeight))continue;
      candidates.push({left,top:space.top,maxHeight:available,
        cropped:available+.01<height,column:seen.size-1});
    }
  }
  return candidates.sort((a,b)=>Number(a.cropped)-Number(b.cropped) ||
    (a.cropped ? b.maxHeight-a.maxHeight : a.column-b.column) || a.top-b.top)[0];
}
/** PopupDuelSelectCardItem groups consecutive locations/controllers. Its
 * status uses the original type and current public level/scale/position. */
export function nativeDuelTargetRefs(events=[]) {
  const cleared=Math.max(0,...events.filter(event=>event.type==='chain_end').map(event=>Number(event.id)||0));
  return events.filter(event=>event.type==='targets' && Number(event.id)>cleared).flatMap(event=>event.targets||[]);
}
export function nativeDuelPickerItems(prompt, {selectedIds=[], player=0, cardState, chains=[], targets=[]}={}) {
  const choices=Number(prompt?.kind)===31 ? prompt.actions||[] : [
    ...(Number(prompt?.kind)===23?(prompt.mandatory||[]).map((card,index)=>({mandatory:true,mandatoryIndex:index,card,label:card.name})):[]),
    ...nativeDuelCardChoices(prompt)];
  const same=(a,b)=>a && b && a.player===b.player && a.location===b.location && a.sequence===b.sequence;
  return choices.filter(action=>action.card).map((action,index,items)=>{
    const original=action.card,live=cardState?.(original),card=live?.code===original.code?{...original,...live}:original,
      location=Number(original.location)||0,opponent=Number(original.player)!==Number(player),
      prior=Number(prompt?.kind)===26 && action.selected===true,
      group=`${original.player}:${original.location}:${prior}:${!!action.mandatory}`,
      previous=items[index-1]?.card,next=items[index+1]?.card,
      type=Number(card.type)||0,originType=Number(original.type)||type,
      chain=chains.find(entry=>same(entry.at||entry.card,original)),
      icon=location&2?'locationHand':location&1?'locationDeck':location&64?'locationExtra':location&16?'locationGrave':location&32?'locationRemoved':location&128?'locationOverlay':location&12?opponent?'locationOpField':'locationMyField':location&256?'locationSearch':null,
      count=selectedIds.filter(id=>String(id)===String(action.id)).length;
    const sameGroup=(other,otherAction)=>other && `${other.player}:${other.location}:${Number(prompt?.kind)===26 && otherAction?.selected===true}:${!!otherAction?.mandatory}`===group;
    return {action,group,groupStart:!sameGroup(previous,items[index-1]),
      groupEnd:!sameGroup(next,items[index+1]),opponent,search:!!(location&256),locationIcon:icon,prior,mandatory:!!action.mandatory,
      faceDown:card.position!=null && !(Number(card.position)&5),
      levelIcon:type&1 ? type&0x4000000?'typeLink':type&0x800000?'typeRank':'typeLevel':null,
      level:type&0x4000000?Number(card.link)||Number(card.level)||0:Number(card.rank)||Number(card.level)||0,
      pendulum:!!(originType&0x1000000),scale:Number(card.lscale)||0,tuner:!!(originType&0x1000),
      chainNumber:chain?.number||card.chain_number||0,target:!!card.target || targets.some(ref=>same(ref,original)),
      selected:!!action.mandatory || prior || count>0,order:prompt?.ordered ? selectedIds.findIndex(id=>String(id)===String(action.id))+1:0,count};
  });
}
function viewGlyph(panel, button, hidden) {
  const doc=panel.ownerDocument;if(!doc?.createElementNS || button.querySelector('.native-view-glyph'))return;
  const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('native-view-glyph');
  svg.setAttribute('viewBox','-17 -13 34 26');svg.setAttribute('aria-hidden','true');
  const line=(x1,y1,x2,y2,width,accent=false)=>{
    const node=doc.createElementNS('http://www.w3.org/2000/svg','line');
    for(const [key,value] of Object.entries({x1,y1,x2,y2,'stroke-width':width}))node.setAttribute(key,String(value));
    if(accent)node.classList.add('accent');svg.appendChild(node);
  };
  // FightSceneViewGlyph uses the tab's 34x26 inset, sampled sine eye rails,
  // and the same three-bar return glyph when its native window is hidden.
  const w=14.62,h=6.5;
  if(hidden) {
    line(-w*.55,-h*.3,0,-h*1.05,2);line(0,-h*1.05,w*.55,-h*.3,2);
    for(let i=0;i<2;i++)line(-w*.55,h*(.35+i*.7),w*.55,h*(.35+i*.7),1.5,true);
  }else {
    for(let i=0;i<20;i++)for(const side of [-1,1])line(-w+2*w*i/20,side*Math.sin(i*Math.PI/20)*h,-w+2*w*(i+1)/20,side*Math.sin((i+1)*Math.PI/20)*h,1.8);
    for(let i=0;i<16;i++)line(Math.cos(i*Math.PI/8)*h*.54,Math.sin(i*Math.PI/8)*h*.54,Math.cos((i+1)*Math.PI/8)*h*.54,Math.sin((i+1)*Math.PI/8)*h*.54,1.8,true);
    const scene=panel.dataset.popupScene;
    if(scene==='ancient-egypt'){line(w*.45,h*.75,w*.25,h*1.7,1.5,true);line(-w*.7,h*.4,-w*1.05,h,1.5,true);}
    else if(scene==='battle-academy')for(const side of [-1,1])line(side*w*1.15,h*.35,side*w*1.15,-h*.35,1.5,true);
    else {line(-w*.35,-h*1.55,w*.35,-h*1.55,1,true);line(-w*.2,h*1.55,w*.2,h*1.55,1,true);}
  }
  button.replaceChildren(svg);
}
function decoratePicker(panel,prompt,options) {
  const doc=panel.ownerDocument;if(!doc?.createElement)return;
  const source=options.selectedIds?.length ? options.selectedIds : Array.from(panel.querySelectorAll('.selected')).map(button=>button.dataset.actionId),
    items=nativeDuelPickerItems(prompt,{...options,selectedIds:source}),byId=new Map(items.filter(item=>!item.mandatory).map(item=>[String(item.action.id),item])),
    byMandatory=new Map(items.filter(item=>item.mandatory).map(item=>[String(item.action.mandatoryIndex),item]));
  for(const button of [...panel.querySelectorAll('[data-action-id], [data-confirm-card]'),...panel.querySelectorAll('[data-mandatory-material]')]) {
    const item=button.dataset.mandatoryMaterial!==undefined?byMandatory.get(button.dataset.mandatoryMaterial):byId.get(String(button.dataset.actionId??button.dataset.confirmCard));if(!item || !button.querySelector('img'))continue;
    button.dataset.nativeCard='true';button.dataset.groupStart=String(item.groupStart);button.dataset.groupEnd=String(item.groupEnd);
    button.dataset.groupOwner=item.search?'search':item.opponent?'opponent':'self';
    const name=item.action.card.name||item.action.label||'卡片';
    button.setAttribute('aria-label',item.mandatory?`固定素材：${name}，不可撤回`:item.prior?`撤回素材：${name}`:name);
    button.dataset.materialState=item.mandatory?'mandatory':item.prior?'prior':'';
    const image=button.querySelector('img');image.classList.add('native-picker-face');
    const label=button.querySelector(':scope > span');if(label)label.classList.add('native-picker-label');
    const selected=button.classList.contains('selected') || item.selected;
    button.dataset.nativeSelected=String(selected && Number(prompt.kind)!==31);
    if(button.querySelector('.native-picker-status'))continue;
    const node=(tag,cls)=>{const element=doc.createElement(tag);element.className=cls;return element;},
      icon=(name,cls,alt='')=>{const element=node('img',cls);element.src=`/assets/mac-duel-popup/${name}.png`;element.alt=alt;return element;};
    const band=node('i','native-picker-band');band.setAttribute('aria-hidden','true');button.appendChild(band);
    if(item.groupStart && item.locationIcon) {
      const head=node('i','native-picker-head');head.appendChild(icon(item.locationIcon,'native-picker-location'));button.appendChild(head);
    }
    const status=node('span','native-picker-status');
    if(item.mandatory || item.prior || Number(prompt.kind)===20) {
      const role=node('span','native-picker-material');
      role.textContent=item.mandatory?'✓ 固定素材':item.prior?'已选 · 点击撤回':`解放值 ${Number(item.action.release_value??1)}`;
      button.appendChild(role);
    }
    if(item.faceDown)status.appendChild(icon('cardBack','native-picker-back','里侧表示'));
    const stat=(name,value,label)=>{const group=node('span','native-picker-stat');group.dataset.nativeStat=name==='typePendulum'?'pendulum':'level';group.appendChild(icon(name,'',label));const text=node('span','');text.textContent=String(value);group.appendChild(text);status.appendChild(group);};
    if(item.levelIcon)stat(item.levelIcon,item.level,item.levelIcon==='typeLink'?'Link':item.levelIcon==='typeRank'?'阶级':'等级');
    if(item.pendulum)stat('typePendulum',item.scale,'灵摆刻度');
    if(item.tuner)status.appendChild(icon('tuner','native-picker-tuner','调整'));
    button.appendChild(status);
    if(selected && Number(prompt.kind)!==31 && (item.order || prompt.allow_duplicates)) {
      const marker=node('b','native-picker-order');marker.textContent=String(item.order || item.count || source.filter(id=>String(id)===String(item.action.id)).length);button.appendChild(marker);
    }
    if(item.chainNumber) {
      const marker=node('b','native-picker-chain');marker.textContent=String(item.chainNumber);button.appendChild(marker);
    }else if(item.target)button.appendChild(icon('target','native-picker-target'));
  }
}
/** Keep the engine's existing buttons and response IDs; only add the native
 * card orientations and phase dial content around those exact controls. */
export function decorateDuelPrompt(panel, prompt, currentPhase, options={}) {
  if(!panel||!prompt||!panel.querySelectorAll||!panel.querySelector)return;
  panel.dataset.nativeForced=nativeDuelForcedChain(prompt)?'true':'';
  const buttons=Array.from(panel.querySelectorAll('[data-action-id]'));
  const byId=new Map((prompt.actions||[]).map(action=>[String(action.id),action]));
  const position=panel.dataset.mode!=="field" && prompt.kind===19;
  const phase=[10,11].includes(prompt.kind)&&!panel.querySelector('[data-open-context-choice]')&&buttons.length>0&&buttons.every(button=>["phase","end","shuffle"].includes(byId.get(button.dataset.actionId)?.kind));
  const yesNo=panel.dataset.mode!=="field" && Number(prompt.kind)===13,optionsPrompt=panel.dataset.mode==='choice' && !position && !yesNo;
  panel.dataset.nativeCommandRow=panel.dataset.mode==='context' && panel.querySelectorAll('.native-card-command').length>0?'true':'';
  panel.dataset.nativePrompt=position?"position":phase?"phase":yesNo?'yes-no':optionsPrompt?'options':panel.dataset.mode==='selection'?'cards':"";
  // A classic/disabled 3D field restores the authored picker status instead
  // of the compact footer used by the integrated scene composition.
  panel.dataset.popupScene=['battle-academy','ancient-egypt','duel-city','skyscraper','light-court'].includes(options.scene)?options.scene:'classic';
  for(const button of panel.querySelectorAll('[data-view-field], [data-return-selection]'))viewGlyph(panel,button,button.hasAttribute('data-return-selection'));
  if(panel.dataset.mode==='selection')decoratePicker(panel,prompt,options);
  if(panel.dataset.mode==='field-select' && panel.ownerDocument?.createElement)for(const button of panel.querySelectorAll('[data-submit-actions], [data-cancel-actions], [data-skip-duel-action], [data-reset-actions]')) {
    if(button.querySelector('.native-field-symbol'))continue;
    const caption=panel.ownerDocument.createElement('span');caption.className='native-field-caption';caption.textContent=button.textContent;
    const symbol=panel.ownerDocument.createElement('i');symbol.className='native-field-symbol';
    button.dataset.fixedAction=button.hasAttribute('data-submit-actions')?'decide':'cancel';button.replaceChildren(symbol,caption);
  }
  if(yesNo)for(const button of buttons)if(byId.get(button.dataset.actionId)?.kind==='yes')button.classList.add('primary');
  if(position)for(const button of buttons) {
    const action=byId.get(button.dataset.actionId),image=button.querySelector('img');
    if(!action||!image)continue;
    button.dataset.position=String(action.position);
    if(Number(action.position)&10)image.src="/assets/mac-appearance/sleeve/1070001.png";
  }
  if(phase) {
    const title=panel.querySelector('h3');if(title)title.textContent="选择阶段";
    const list=panel.querySelector('.prompt-actions');
    for(const [key,glyphText,captionText] of [["main1","M1","主要阶段 1"],["battle","BP","战斗阶段"],["main2","M2","主要阶段 2"],["end","END","结束阶段"]]) {
      let button=buttons.find(button=>{const action=byId.get(button.dataset.actionId);return key==="end"?action?.kind==="end":action?.kind==="phase"&&(key==="main2"?action.label.includes("2"):key==="battle"?action.label.includes("战斗"):action.label.includes("1"));});
      if(!button)button=list.querySelector(`[data-phase="${key}"]`);
      if(!button){button=panel.ownerDocument.createElement('button');button.type="button";button.disabled=true;list.appendChild(button);}
      button.dataset.phase=key;
      delete button.dataset.current;
      delete button.dataset.closeDuelPhase;
      if(!button.dataset.actionId)button.disabled=true;
      const normalized=String(currentPhase||"").replace(/\s+/g,"");
      if(normalized===captionText.replace(/\s+/g,"")) {
        button.dataset.current="true";
        button.dataset.closeDuelPhase="true";
        button.disabled=false;
      }
      if(!button.querySelector('.native-phase-glyph')) {
        const glyph=panel.ownerDocument.createElement('b');glyph.className="native-phase-glyph";glyph.textContent=glyphText;
        const caption=button.querySelector('span')||panel.ownerDocument.createElement('span');caption.textContent=captionText;
        button.replaceChildren(glyph,caption);
      }
      list.appendChild(button);
    }
    for(const button of buttons)if(byId.get(button.dataset.actionId)?.kind==="shuffle")button.remove();
    const close=panel.querySelector('[data-close-duel-actions]');
    if(close){close.textContent="取消";close.classList.add('native-phase-cancel');panel.appendChild(close);}
  }
}
/** Content-driven popup placement. The action list scrolls, while response
 * controls retain a visible footer like FightDuelPopupLayout.Footer. */
export function layoutDuelPopup(
  panel,
  host,
  { anchor, contextRef, mode = panel?.dataset?.mode, prompt, phase, selectedIds=[], player=0, cardState, chains=[], targets=[], scene } = {},
) {
  if (!panel || !host || panel.hidden) return null;
  decorateDuelPrompt(panel,prompt,phase,{selectedIds,player,cardState,chains,targets,scene});
  if(panel.dataset.nativePrompt==="phase")mode="phase";
  const v = measureDuelViewport(host),
    parent = host.parentElement || host.parent;
  const elements = Array.from(
    parent?.querySelectorAll?.(
      ".native-lp, .native-duel-controls, .native-duel-speed, #native-card-info, .native-turn, #native-prompt-hint, .native-duel-guide, .native-duel-clock-layer:not([hidden]) .native-duel-clock:not([hidden])",
    ) || [],
  );
  const obstacles = elements.map((e) => logicalRect(e, v)).filter(Boolean);
  const inset = Math.min(12, v.width / 4, v.height / 4);
  const safe = {
    left: inset,
    top: inset,
    right: v.width - inset,
    bottom: v.height - inset,
  };
  const popupScale = duelPopupScale(v);
  // The compact operator status has a fixed screen size, unlike the scaled
  // native picker. Reserve its rendered height, including an overdue line.
  const compactClocks = Array.from(parent?.querySelectorAll?.(
    '.native-duel-clock-layer[data-compact="true"]:not([hidden]) .native-duel-clock:not([hidden])',
  ) || []).map(element=>logicalRect(element,v)).filter(Boolean),
    reserveClock = ['selection','choice','phase'].includes(mode) && compactClocks.length>0;
  if(reserveClock) {
    const labels=Array.from(parent?.querySelectorAll?.('.native-turn, #native-prompt-hint')||[])
      .map(element=>logicalRect(element,v)).filter(Boolean);
    safe.top=Math.min(safe.bottom,Math.max(safe.top,...[...compactClocks,...labels].map(status=>status.bottom+8)));
  }
  const availableWidth = safe.right - safe.left;
  let availableHeight = safe.bottom - safe.top;
  const commandButtons=Array.from(panel.querySelectorAll?.('.native-card-command')||[]),commandRow=panel.dataset.nativeCommandRow==='true',
    commandCount=commandButtons.length,
    commandStep=commandCount>1?Math.max(96,Math.min(124,(availableWidth/popupScale-116)/(commandCount-1))):124;
  const cardCount=panel.querySelectorAll?.('.prompt-actions > button:has(img)')?.length || 0;
  const pickerCount=nativeDuelPickerItems(prompt).length||cardCount;
  const previousPopup=popupHistory.get(panel),pickerWidth=mode==='field' && previousPopup?.sourceNativeWidth
    ?previousPopup.sourceNativeWidth:pickerCount===1?singleCardPopupWidth(panel,420):clamp(pickerCount*150+56,420,956);
  const body=panel.querySelector?.('.native-prompt-message')?.textContent||'',yesNoWidth=body.split('\n').some(line=>measuredTextWidth(panel,line,22,400)>510)?540:440;
  const desiredWidth =
    commandRow?116+Math.max(0,commandCount-1)*commandStep:panel.dataset.nativePrompt==="phase"?740:panel.dataset.nativePrompt==="position"?(cardCount>2?540:400):mode === "selection"
      ? pickerWidth
      : mode === 'field' ? 48 : mode === 'field-select' ? 796
      : panel.dataset.nativePrompt==='yes-no' ? yesNoWidth : mode === 'choice' ? 500
      : mode === "zone"
        ? 480
        : mode === "context"
          ? 280
          : mode === "ai"
            ? 300
            : 420;
  const nativeWidth = Math.min(desiredWidth, availableWidth / popupScale),
    width = nativeWidth * popupScale;
  let heightLimit = Math.min(
    availableHeight / popupScale,
    mode === "field" ? 36 : mode === 'field-select' ? 129
      : mode === "selection"
      ? 600
        : mode === "context"
          ? 420
          : mode === "zone"
            ? 400
            : mode === "ai"
              ? 360
              : 520,
  );
  panel.style.width = nativeWidth + "px";
  panel.style.maxWidth = availableWidth / popupScale + "px";
  panel.style.maxHeight = heightLimit + "px";
  panel.style.transform = popupScale === 1 ? "none" : `scale(${popupScale})`;
  panel.style.transformOrigin = "top left";
  panel.style.right = panel.style.bottom = "auto";
  const heading=Math.max(30,(Number(panel.querySelector?.('h3')?.offsetHeight)||28)+4);
  panel.style.setProperty?.('--native-title-height',heading+'px');
  if(reserveClock && mode==='selection') {
    const aiStatus=panel.querySelector?.('.ai-status'),aiControls=panel.querySelector?.('.native-ai-controls'),
      statusHeight=Number(aiStatus?.offsetHeight)||0,controlsHeight=Number(aiControls?.offsetHeight)||0,
      overhang=Math.max(panel.querySelector?.('[data-view-field]')?37:0,statusHeight?statusHeight+104:0,controlsHeight?controlsHeight+48:0)*popupScale;
    // Paused AI pickers keep their status and resume controls above the card
    // list. Measure the wrapped text after setting the native popup width.
    safe.top=Math.min(safe.bottom,safe.top+overhang);
    availableHeight=safe.bottom-safe.top;
    heightLimit=Math.min(heightLimit,availableHeight/popupScale);
    panel.style.maxHeight=heightLimit+'px';
  }
  const listHeight=reserveClock && mode==='selection'?clamp(heightLimit-heading-112,0,260):260;
  panel.style.setProperty?.('--native-card-list-height',listHeight+'px');
  panel.style.setProperty?.('--native-card-overflow-y',listHeight<240?'auto':'hidden');
  panel.style.setProperty?.('--native-card-content-width',Math.max(150,pickerCount*150)+'px');
  panel.style.setProperty?.('--native-position-step',(cardCount>2?160:164)+'px');
  panel.style.setProperty?.('--native-command-step',commandStep+'px');
  const palettes={
    // Opacity belongs to the common popup surface in CSS. Keeping opaque
    // palette swatches avoids multiplying the scene and popup alpha twice.
    'battle-academy':['#ded8c9','#eae5d9','#436174','#819098','#466477','#253b49','#314754','#707b80','#f6f0e3'],
    'ancient-egypt':['#302417','#423220','#735335','#af915e','#d6b779','#f1dfc0','#e5d6bc','#af9b7d','#fff0d1'],
    'duel-city':['#202831','#2b3540','#574535','#a18b6d','#d2ae79','#e9dcc7','#dbdfdf','#99a2a8','#fff0d5'],
    'light-court':['#ece5d8','#f4efE5','#dcd5c8','#c4b080','#a78f5d','#495366','#495366','#727782','#ece5d8'],
    'classic':['#000001','#0c2432','#125471','#73909e','#5dcbe3','#e9f1f5','#e5edf2','#93a3ac','#f2fbff']
  },palette=palettes[scene==='skyscraper'?'duel-city':scene] || palettes.classic,
    keys=['panel','raised','action','edge','accent','heading','text','muted','primary-text'];
  for(let i=0;i<keys.length;i++){
    const key=`--popup-${keys[i]}`;
    if(palette)panel.style.setProperty?.(key,palette[i]);else panel.style.removeProperty?.(key);
  }
  let height =
    Math.min(
      commandRow?138:mode==='field'?36:mode==='field-select'?129:Number(panel.offsetHeight) ||
        Math.min(mode === "selection" ? 370 : 300, heightLimit),
      heightLimit,
    ) * popupScale;
  const rawCard = anchor?.bounds || anchor?.cardBounds;
  const card =
    rawCard &&
    ["left", "right", "top", "bottom"].every((key) =>
      Number.isFinite(rawCard[key]),
    )
      ? rawCard
      : null;
  const anchorX = Number(anchor?.anchorX ?? anchor?.x),
    anchorY = Number(anchor?.anchorY ?? anchor?.y);
  const x = Number.isFinite(anchorX) ? anchorX : v.width * 0.5,
    y = Number.isFinite(anchorY) ? anchorY : v.height * 0.5;
  let candidates;
  if (mode === "context") {
    const r = card || {
      left: x - 40,
      right: x + 40,
      top: y - 50,
      bottom: y + 50,
    };
    const commandAction=commandButtons.length && (prompt?.actions||[]).find(action=>commandButtons.some(button=>button.dataset.actionId?button.dataset.actionId===String(action.id):button.dataset.nativeCommand===action.kind)),
      reference=contextRef||commandAction?.card,location=Number(reference?.location)&0x7f,opponent=reference?.player!==undefined && reference.player!==player,
      nativeOffset=location===2?opponent?-200:250:location&0x41?opponent?-150:230:opponent?-150:150;
    const nativeTop=y-(nativeOffset+48)*popupScale;
    // MDPro3 keeps each command group centred on its card. A raised hand
    // needs room for the whole browser row, including its hover captions;
    // that clearance may move it up, but must not dock it beside the card.
    candidates = commandRow ? [{
      left:x-width/2,
      top:card && location===2 && !opponent ? Math.min(nativeTop,card.top-height-14) : nativeTop,
    }] : [
      {
        left: r.left + (r.right - r.left - width) / 2,
        top: r.top - height - 14,
      },
      { left: r.right + 14, top: r.top },
      { left: r.left - width - 14, top: r.top },
      { left: r.left + (r.right - r.left - width) / 2, top: r.bottom + 14 },
    ];
  } else if (mode === "field") {
    candidates=[{left:(v.width+pickerWidth*popupScale)/2-52*popupScale,top:v.height-37*popupScale}];
  } else if (mode === 'field-select') {
    candidates=[{left:(v.width-width)/2,top:(v.height-1080*popupScale)/2+(1080-620-48)*popupScale}];
  } else if (mode === "zone")
    candidates = [
      { left: (v.width - width) / 2, top: Math.max(100, v.height * 0.15) },
    ];
  else if (mode === "selection")
    candidates = [
      { left: (v.width - width) / 2, top: (safe.top+safe.bottom-height)/2 },
    ];
  else if (mode === "ai") {
    const status=panel.querySelector?.('.ai-status'),
      minimumHeight=status?Math.max(0,height-(Number(status.clientHeight)||0)*popupScale)+24*popupScale:110*popupScale,
      dock=aiPopupDock(safe,width,height,obstacles,popupScale,minimumHeight);
    if(dock) {
      heightLimit=Math.min(heightLimit,dock.maxHeight/popupScale);
      panel.style.maxHeight=heightLimit+'px';
      height=Math.min(Number(panel.offsetHeight)||height/popupScale,heightLimit)*popupScale;
    }
    candidates = [{left:dock?.left??safe.right-width,top:dock?.top??safe.top}];
  }
  else
    candidates = [
      { left: (v.width - width) / 2, top: (safe.top+safe.bottom-height)/2 },
    ];
  const occupied =
    ["context", "field"].includes(mode) && card
      ? [...obstacles, card]
      : obstacles;
  const positions = candidates.map((candidate, index) => {
    const edgeInset=mode==='field'?0:inset;
    const left = clamp(
      candidate.left,
      edgeInset,
      Math.max(edgeInset, v.width-edgeInset - width),
    );
    const top = clamp(
      candidate.top,
      reserveClock?safe.top:edgeInset,
      Math.max(reserveClock?safe.top:edgeInset, v.height-edgeInset - height),
    );
    const r = { left, top, right: left + width, bottom: top + height };
    return {
      ...r,
      score:
        occupied.reduce((total, obstacle) => total + overlap(r, obstacle), 0) +
        index * 0.01,
    };
  });
  const result = positions.sort((a, b) => a.score - b.score)[0];
  panel.style.left = result.left + "px";
  panel.style.top = result.top + "px";
  panel.style.setProperty?.("--duel-popup-height", heightLimit + "px");
  const layout={ ...result, width, height, nativeWidth, popupScale, viewport: v },previous=popupHistory.get(panel),
    signature=`${prompt?.id||prompt?.kind}:${mode}:${commandRow?commandButtons.map(button=>button.dataset.actionId||button.dataset.nativeCommand).join(','):(prompt?.actions||[]).map(action=>action.id).join(',')}`;
  if(panel.animate && prompt && previous?.signature!==signature && (mode==='field' || ['cards','options','yes-no','position','phase'].includes(panel.dataset.nativePrompt))) {
    const start=mode==='field' && previous?previous.top-v.height:v.height-result.top;
    panel.animate([{translate:`0 ${start}px`},{translate:'0 0'}],{duration:100,easing:popupEase});
  }
  if(commandRow && panel.animate && previous?.signature!==signature)
    for(const button of commandButtons)button.animate([{scale:'0'},{scale:'1'}],{duration:100,easing:popupEase});
  popupHistory.set(panel,{...layout,signature,mode,sourceNativeWidth:mode==='field'?pickerWidth:nativeWidth});
  return layout;
}
