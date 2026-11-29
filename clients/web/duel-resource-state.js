/** Load only cards in an authorized public state before presenting that state. */
export function createDuelResourceStateQueue({ensureCards,cardCodes,isReady,scope,isCurrent,
  onBusy=()=>{},onReady=()=>{},onError=()=>{},onProgress=()=>{}}) {
  let owner=null,ownerScope=null,latest=null,revision=-1,active=null,busy=false,failed=false,generation=0;
  const key=value=>typeof value==='string'?value:JSON.stringify(value);
  function setBusy(value,scopeValue=ownerScope) {
    if(busy===value)return;
    busy=value;onBusy(value,scopeValue);
  }
  function retire() {
    generation++;
    const previous=active;active=null;latest=null;failed=false;
    previous?.controller.abort();
    setBusy(false);
  }
  function current(record) {
    return active===record && generation===record.generation && owner===record.owner &&
      !record.controller.signal.aborted && isCurrent(record.scope);
  }
  async function drain(record) {
    try {
      while(latest && current(record)) {
        const entry=latest;
        if(!isReady(entry.state)) {
          setBusy(true,record.scope);
          const codes=[...new Set((cardCodes(entry.state) || []).map(Number)
            .filter(code=>Number.isSafeInteger(code) && code>0))];
          await ensureCards(codes,{signal:record.controller.signal,
            onProgress:progress=>{if(current(record))onProgress(progress,record.scope);}});
          if(!current(record))return;
          // A newer revision or same-revision projection may include more
          // visible cards. Check that view before releasing the presentation.
          if(latest!==entry)continue;
        }
        if(!current(record))return;
        setBusy(false,record.scope);
        onReady(entry.state,entry.options);
        if(latest===entry)latest=null;
      }
    } catch(error) {
      if(current(record)) {
        failed=true;
        setBusy(true,record.scope);
        onError(error,latest?.state,latest?.options,record.scope);
      }
    } finally {
      if(active===record)active=null;
    }
  }
  function start() {
    if(active)return active.promise;
    if(failed || !latest || !isCurrent(ownerScope))return Promise.resolve();
    const record={owner,scope:ownerScope,generation,controller:new AbortController(),promise:null};
    active=record;record.promise=drain(record);return record.promise;
  }
  return {
    enqueue(state,options={}) {
      const scopeValue=scope(state),scopeKey=key(scopeValue);
      if(!isCurrent(scopeValue))return Promise.resolve();
      if(owner!==scopeKey) {retire();owner=scopeKey;ownerScope=scopeValue;revision=-1;}
      if(!state || !Number.isSafeInteger(state.revision) || state.revision<revision)return Promise.resolve();
      revision=state.revision;latest={state,options};return start();
    },
    retry() {failed=false;return start();},
    clear() {retire();owner=null;ownerScope=null;revision=-1;},
    get pending() {return busy;},
  };
}
