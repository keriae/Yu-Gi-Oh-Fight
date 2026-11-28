/** Preserve native DRAW/MOVE/POS_CHANGE instances across batched snapshots.
 * DRAW takes just the top count cards; hand/deck sequences refer to the
 * message's intermediate state, before later removals and hand shuffles. */
const locationZones = new Map([[1,'deck'],[2,'hand'],[4,'monster'],[8,'spell'],[16,'grave'],[32,'banished'],[64,'extra']]);
const keyOf = ref => `${ref.player}:${Number(ref.location)&0x7f}:${ref.sequence}`;
const overlayOf = (ref,flag) => Boolean(flag||(Number(ref?.location)&0x80));

/** GameCard.MoveAsync's early model-free returns, before creating a tween. */
export function nativeMovementSkip(event) {
  if(event.type!=='move'||!event.from||!event.to)return false;
  const from=Number(event.from.location)&0x7f,to=Number(event.to.location)&0x7f,
    fromOverlay=Boolean(event.from_overlay||(Number(event.from.location)&0x80)),
    toOverlay=Boolean(event.to_overlay||(Number(event.to.location)&0x80)),
    modeled=to===2||!toOverlay&&(to===4||to===8);
  return from===to&&fromOverlay===toOverlay&&!modeled||fromOverlay&&(to===64||Boolean(Number(event.reason)&0x400));
}

/** OcgCore.SyncNextMoveState skips only native data updates. A matching
 * return-to-deck waits150ms BEFORE starting this MOVE, then lets the next
 * message run concurrently. The final MOVE awaits its complete animation.
 * activeCounts keys are controller:location for original moving-to counters. */
export function nativeMovementMessageSpec(event,nextEvent,activeCounts=new Map()) {
  const animation_skip=nativeMovementSkip(event);
  if(animation_skip)return {animation_skip,native_move_sync:0,native_move_delay:0};
  let native_move_sync=0;
  if(event.type==='move'&&nextEvent?.type==='move'&&event.from&&event.to&&nextEvent.from&&nextEvent.to) {
    const from=Number(event.from.location)|(event.from_overlay?0x80:0),to=Number(event.to.location)|(event.to_overlay?0x80:0),
      nextFrom=Number(nextEvent.from.location)|(nextEvent.from_overlay?0x80:0),nextTo=Number(nextEvent.to.location)|(nextEvent.to_overlay?0x80:0);
    if(!(from&16)&&to===16||!(from&32)&&to===32) {
      if([16,32].includes(nextTo)&&Number(activeCounts.get(`${nextEvent.to.player}:${nextTo}`)||0)<4)native_move_sync=1;
    } else if(!(from&1)&&to===1&&from===nextFrom&&to===nextTo)native_move_sync=2;
  }
  return {animation_skip,native_move_sync,native_move_delay:native_move_sync===2?150:0};
}

export function nativeMovementEvents(events, snapshot, {handShuffles=false}={}) {
  const ordered=events.slice().sort((a,b)=>Number(a.id)-Number(b.id));
  const counts=snapshot.players.map(player=>Object.fromEntries([...locationZones].map(([location,zone])=>[location,player.zones?.[zone]?.length||0])));
  const adjust=(ref,delta,overlay)=>{if(!overlayOf(ref,overlay)&&counts[ref?.player]&&locationZones.has(Number(ref.location)&0x7f))counts[ref.player][Number(ref.location)&0x7f]+=delta;};
  // Recover the pre-message sizes even for an opening draw or a reconnect.
  for(const event of ordered.slice().reverse()) {
    if(event.type==='draw'&&counts[event.player]) {counts[event.player][1]+=event.count;counts[event.player][2]-=event.count;}
    else if(event.type==='move'&&event.from&&event.to) {adjust(event.to,-1,event.to_overlay);adjust(event.from,1,event.from_overlay);}
  }
  const movements=[],arrivals=new Map();
  const shift=(ref,delta,inclusive)=>{
    if(![1,2,16,32,64].includes(Number(ref.location)&0x7f))return;
    for(const slots of [arrivals]) {
      const changed=[...slots].filter(([key])=>{const [player,location,sequence]=key.split(':').map(Number);return player===ref.player&&location===(Number(ref.location)&0x7f)&&(inclusive?sequence>=ref.sequence:sequence>ref.sequence);});
      for(const [key] of changed)slots.delete(key);
      for(const [key,value] of changed){const sequence=Number(key.split(':')[2])+delta;slots.set(keyOf({...ref,sequence}),value);}
    }
  };
  const trace=movement=>{
    // This map tracks ordinary slots, never the material sharing its host's
    // short GPS. A detached material starts its own confirmation trail.
    const fromOverlay=overlayOf(movement.from,movement.from_overlay),toOverlay=overlayOf(movement.to,movement.to_overlay),
      previous=fromOverlay?[]:arrivals.get(keyOf(movement.from))||[];
    if(!fromOverlay){arrivals.delete(keyOf(movement.from));shift(movement.from,-1,false);}
    if(!toOverlay){shift(movement.to,1,true);arrivals.set(keyOf(movement.to),[...previous,movement]);}
    movements.push(movement);
  };
  for(const [eventIndex,event] of ordered.entries()) {
    if(event.type==='draw'&&counts[event.player]) {
      const deckCount=counts[event.player][1],handCount=counts[event.player][2];
      for(let index=0;index<event.count;index++)trace({...event,
        from:{player:event.player,location:1,sequence:deckCount-1-index},
        to:{player:event.player,location:2,sequence:handCount+index},
        from_position:event.deck_reversed?1:Number(event.from_position??8),to_position:event.cards?.[index]?.position??1,fromCount:deckCount,toCount:handCount+event.count,
        ...((Number(event.cards?.[index]?.position)&5)===5?{to_public_hand:true}:{}),
        ...(event.cards?.[index]?.code?{card:{...event.cards[index]}}:{})});
      counts[event.player][1]-=event.count;counts[event.player][2]+=event.count;
    } else if(event.type==='move'&&event.from&&event.to) {
      const fromCount=counts[event.from.player]?.[Number(event.from.location)&0x7f]||1;
      adjust(event.from,-1,event.from_overlay);adjust(event.to,1,event.to_overlay);
      const tokenMove=Number(event.card?.type)&0x4000?event.from.location===0?'in':event.to.location===0?'out':null:null;
      trace({...event,...nativeMovementMessageSpec(event,ordered[eventIndex+1]),
        ...(overlayOf(event.from,event.from_overlay)?{from_overlay:true}:{}),
        ...(overlayOf(event.to,event.to_overlay)?{to_overlay:true}:{}),
        ...(tokenMove?{token_move:tokenMove}:{}),fromCount,toCount:counts[event.to.player]?.[Number(event.to.location)&0x7f]||1});
      if(handShuffles&&!overlayOf(event.from,event.from_overlay)&&(Number(event.from.location)&0x7f)===2) {
        // MoveAsync refreshes the remaining physical hand slots immediately,
        // while the departing card is still travelling to its destination.
        const player=event.from.player,count=counts[player][2];
        for(const [key,trail] of [...arrivals])if(key.startsWith(`${player}:2:`)&&trail.some(step=>step.shuffle_hand_step)) {
          const at={player,location:2,sequence:Number(key.split(':')[2])},previous=trail.at(-1)?.card;
          trace({...event,type:'hand_layout',hand_layout_step:true,from:at,to:{...at},
            card:previous,fromCount,toCount:count,to_position:previous?.position,
            ...((Number(previous?.position)&5)===5?{to_public_hand:true}:{})});
        }
      }
    } else if(event.type==='position'&&event.at&&[4,8].includes(Number(event.at.location)&0x7f)) {
      const count=counts[event.at.player]?.[Number(event.at.location)&0x7f]||1;
      trace({...event,from:{...event.at},to:{...event.at},to_position:event.position,fromCount:count,toCount:count});
    } else if(event.type==='swap') {
      // SWAP is one engine message: capture both old identities before
      // assigning either destination, otherwise A -> B consumes B's trail.
      const pair=(event.moves||[]).map((move,index)=>({...event,...move,type:'move',swap:true,swap_index:index,
        fromCount:counts[move.from?.player]?.[Number(move.from?.location)&0x7f]||1,
        toCount:counts[move.to?.player]?.[Number(move.to?.location)&0x7f]||1})).filter(move=>move.from&&move.to),
        trails=pair.map(move=>overlayOf(move.from,move.from_overlay)?[]:arrivals.get(keyOf(move.from))||[]);
      for(const move of pair)if(!overlayOf(move.from,move.from_overlay))arrivals.delete(keyOf(move.from));
      for(const [index,move] of pair.entries()) {
        if(!overlayOf(move.to,move.to_overlay))arrivals.set(keyOf(move.to),[...trails[index],move]);
        movements.push(move);
      }
    } else if(event.type==='shuffle_deck') {
      // Both SHUFFLE_DECK and REFRESH_DECK erase native deck identities. A
      // later top reveal addresses the replacement slot, not its old arrival.
      for(const key of arrivals.keys())if(key.startsWith(`${event.player}:1:`))arrivals.delete(key);
    } else if(event.type==='shuffle_extra') {
      // Native shuffles the facedown Extra prefix; faceup Pendulum cards
      // keep their fixed slots. Only an explicit latest faceup destination
      // can preserve its arrival across this identity boundary.
      for(const [key,trail] of arrivals)if(key.startsWith(`${event.player}:64:`)&&!(Number(trail.at(-1)?.to_position)&5))arrivals.delete(key);
    } else if(event.type==='shuffle_hand') {
      // Confirmations after the shuffle address new native slots. A public
      // reveal cannot bind them to a pre-shuffle arrival's stale sequence.
      for(const key of arrivals.keys())if(key.startsWith(`${event.player}:2:`))arrivals.delete(key);
      // Native keeps each physical hand slot, erases its old identity and
      // refreshes that slot at140ms. A later MOVE uses the replacement GPS.
      // Expand only complete message-time descriptors, never final hand data.
      if(handShuffles&&event.cards?.length===event.count)for(const [sequence,card] of event.cards.entries()) {
        const at={player:event.player,location:2,sequence};
        trace({...event,type:'shuffle_hand_card',shuffle_hand_step:true,from:at,to:{...at},
          card:{...card,...at},to_position:card.position,fromCount:event.count,toCount:event.count,
          ...((Number(card.position)&5)===5?{to_public_hand:true}:{})});
      }
    } else if(event.type==='confirm') {
      // Searches commonly reveal their hand GPS before SHUFFLE_HAND. That
      // public confirmation identifies each arrival even if its final slot
      // changed. Never guess its identity from the other candidate cards.
      for(const entry of event.cards||[])if(entry.at&&entry.card?.code&&!overlayOf(entry.at))
        for(const movement of arrivals.get(keyOf(entry.at))||[])if(!movement.shuffle_hand_step&&!movement.hand_layout_step) {
          // A known message-time identity/properties remain authoritative;
          // confirmation supplies missing data for that same identity only.
          if(movement.card?.code&&movement.card.code!==entry.card.code)continue;
          movement.card={...entry.card,...movement.card,code:entry.card.code};
        }
    }
  }
  return movements;
}

/** The core may shuffle the hand after a search/recovery. Match known owner
 * cards first, retaining duplicate copies in their predicted slot order;
 * only the still-unknown arrivals fill the remaining slots. Opponent codes
 * stay zero, so their private identities are never inferred. */
export function reconcileHandOrigins(origins, snapshot, {fixedPlayers=new Set()}={}) {
  for(const [player,value] of snapshot.players.entries()) {
    if(fixedPlayers.has(player))continue;
    const hand=value.zones?.hand||[];
    if(!hand.some(card=>card.code))continue;
    const entries=[...origins].filter(([key])=>key.startsWith(`${player}:2:`)).sort(([a],[b])=>Number(a.split(':')[2])-Number(b.split(':')[2]));
    // MOVE calls GameCard.SetCode before reusing its prior model. An explicit
    // native identity therefore supersedes a stale snapshot record.
    const codeOf=entry=>entry.event?.card?.code||entry.record?.card.code||0;
    const used=new Set(),matches=new Map();
    for(const card of hand) {
      const key=keyOf({...card,player}),predicted=origins.get(key);
      const match=predicted&&!used.has(predicted)&&codeOf(predicted)===card.code?predicted:entries.find(([,entry])=>!used.has(entry)&&card.code&&codeOf(entry)===card.code)?.[1];
      if(match){matches.set(key,match);used.add(match);}
    }
    for(const card of hand) {
      const key=keyOf({...card,player});
      if(matches.has(key))continue;
      const unknown=entries.find(([,entry])=>!used.has(entry)&&!codeOf(entry))?.[1];
      if(unknown){matches.set(key,unknown);used.add(unknown);}
    }
    for(const [key] of entries)origins.delete(key);
    for(const [key,entry] of matches)origins.set(key,entry);
  }
}
