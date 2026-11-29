/** Transport envelopes are scoped to one authenticated viewer and live room. */
export function duelTransportScope(scope) {
  return JSON.stringify([scope.accountEpoch,scope.duelEpoch,scope.userId,scope.duelId,
    scope.viewerSide??null,scope.spectator===true]);
}
const tokenValid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const mismatch = () => Object.assign(new Error('对局传输基线已改变，需要完整同步。'),{name:'DuelTransportMismatch'});
const aborted = () => Object.assign(new Error('请求所属对局已改变。'),{name:'AbortError'});
const timeout = () => Object.assign(new Error('对战请求超时，请检查连接后继续。'),{name:'TimeoutError'});
const clockValid = payload => Object.hasOwn(payload,'clock') && (payload.clock === null ||
  typeof payload.clock === 'object' && !Array.isArray(payload.clock));

function applyDuelChanges(state,changes) {
  if (!Array.isArray(changes) || changes.length > 512) throw mismatch();
  for (const change of changes) {
    if (!Array.isArray(change)) throw mismatch();
    const [kind,path,value] = change;
    if (!['set','delete','append','shift'].includes(kind) || change.length !== (kind === 'delete' ? 2 : kind === 'shift' ? 4 : 3) ||
        !Array.isArray(path) || !path.length || path.length > 16 ||
        path.some(key => typeof key !== 'string' && !Number.isSafeInteger(key) ||
          ['__proto__','prototype','constructor'].includes(key)) ||
        ['id','revision','clock','transport'].includes(path[0])) throw mismatch();
    let parent=state;
    for (const key of path.slice(0,-1)) {
      if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent,key) ||
          Array.isArray(parent) && (!Number.isSafeInteger(key) || key < 0 || key >= parent.length) ||
          !Array.isArray(parent) && typeof key !== 'string') throw mismatch();
      parent=parent[key];
    }
    const key=path.at(-1);
    if (!parent || typeof parent !== 'object' ||
        Array.isArray(parent) && (!Number.isSafeInteger(key) || key < 0 || key >= parent.length) ||
        !Array.isArray(parent) && typeof key !== 'string') throw mismatch();
    if (kind === 'set') Object.defineProperty(parent,key,{value,writable:true,enumerable:true,configurable:true});
    else if (kind === 'delete') {
      if (Array.isArray(parent) || !Object.hasOwn(parent,key)) throw mismatch();
      delete parent[key];
    } else if (kind === 'append') {
      if (!Object.hasOwn(parent,key) || !Array.isArray(parent[key]) || !Array.isArray(value)) throw mismatch();
      parent[key]=parent[key].concat(value);
    } else {
      if (!Object.hasOwn(parent,key) || !Array.isArray(parent[key]) || !Number.isSafeInteger(value) ||
          value < 1 || value > parent[key].length || !Array.isArray(change[3])) throw mismatch();
      parent[key]=parent[key].slice(value).concat(change[3]);
    }
  }
  return state;
}

export function createDuelStateTransport() {
  let owner = null, baseline = null, mode = 'unknown';
  const metadata = new WeakMap();
  function select(scope) {
    const key = duelTransportScope(scope);
    if (owner !== key) { owner = key; baseline = null; mode = 'unknown'; }
    return key;
  }
  function matches(scope,current) {
    return baseline && baseline.owner === select(scope) && current?.id === baseline.id &&
      current.revision === baseline.revision;
  }
  return {
    mode(scope) { select(scope); return mode; },
    cursor(scope,current) { return matches(scope,current) ? baseline.token : null; },
    hydrate(payload,scope,current,{fromGet=false}={}) {
      const key = select(scope);
      if (payload && metadata.has(payload)) {
        const source=metadata.get(payload);
        if (source.owner !== key || source.kind==='unchanged' &&
            (!matches(scope,current) || payload.revision!==current.revision || source.token!==baseline.token)) throw mismatch();
        if (source.kind === 'delta' && (!matches(scope,current) ||
            !(source.baseRevision === current.revision && source.baseToken === baseline.token ||
              payload.revision === current.revision && source.token === baseline.token))) throw mismatch();
        return payload;
      }
      const envelope = payload?.transport;
      if (!envelope) {
        if (fromGet && payload && typeof payload === 'object')
          metadata.set(payload,{owner:key,kind:'legacy'});
        return payload;
      }
      if (envelope.version !== 1 || !tokenValid(envelope.state_token)) throw mismatch();
      let state;
      if (envelope.kind === 'full') {
        const {transport,...full} = payload;
        state = full;
      } else if (envelope.kind === 'unchanged') {
        if (!matches(scope,current) || payload.id !== current.id || payload.revision !== current.revision ||
            envelope.base_revision !== current.revision || envelope.state_token !== baseline.token ||
            Object.keys(payload).some(key => !['id','revision','clock','transport'].includes(key)) ||
            !clockValid(payload)) throw mismatch();
        state = {...JSON.parse(baseline.serialized),clock:payload.clock};
      } else if (envelope.kind === 'delta') {
        if (!matches(scope,current) || payload.id !== current.id || !Number.isSafeInteger(payload.revision) ||
            payload.revision < current.revision || envelope.base_revision !== current.revision ||
            envelope.base_token !== baseline.token || !clockValid(payload) ||
            Object.keys(payload).some(name => !['id','revision','clock','changes','transport'].includes(name))) throw mismatch();
        state=applyDuelChanges(JSON.parse(baseline.serialized),payload.changes);
        state.revision=payload.revision;state.clock=payload.clock;
      } else throw mismatch();
      metadata.set(state,{owner:key,kind:envelope.kind,token:envelope.state_token,
        baseRevision:envelope.base_revision,baseToken:envelope.base_token});
      return state;
    },
    accept(state,scope) {
      const key = select(scope), source = metadata.get(state);
      if (!source || source.owner !== key) { baseline = null; return; }
      if (source.kind === 'legacy') { baseline = null; mode = 'legacy'; return; }
      mode = 'compact';
      if(source.kind==='full' || source.kind==='delta')baseline = {owner:key,id:state.id,revision:state.revision,
        serialized:JSON.stringify(state),token:source.token};
    },
    invalidate() { baseline = null; },
    clear() { owner = null; baseline = null; mode = 'unknown'; },
  };
}

/** Share only instantaneous GETs. Consumers keep independent cancellation and
 * deadlines; a mutation barrier retires earlier reads from future recovery. */
export function createDuelRecoveryReads(load,{
  setTimeout:schedule=globalThis.setTimeout,clearTimeout:cancel=globalThis.clearTimeout,
  transportTimeoutMs=35000,
}={}) {
  let owner = null, current = null;
  const active = new Set();
  function finish(record,error,value) {
    if (record.done) return;
    record.done = true; cancel(record.deadline); active.delete(record);
    if (current === record) current = null;
    for (const consumer of [...record.consumers]) consumer.finish(error,value);
  }
  function stop(record) { finish(record,aborted()); record.controller.abort(); }
  function select(scope) {
    const key = duelTransportScope(scope);
    if (owner !== key) {
      for (const record of [...active]) stop(record);
      owner = key; current = null;
    }
    return key;
  }
  function start(scope,key) {
    const record = {scope,key,controller:new AbortController(),consumers:new Set(),done:false,deadline:null};
    current = record; active.add(record);
    record.deadline = schedule(() => { finish(record,timeout()); record.controller.abort(); },transportTimeoutMs);
    Promise.resolve().then(() => {
      if (record.done) throw aborted();
      return load(scope,{signal:record.controller.signal});
    }).then(value => finish(record,null,value),error => finish(record,error));
    return record;
  }
  return {
    read(scope,{signal,timeoutMs=10000}={}) {
      if (signal?.aborted) return Promise.reject(aborted());
      const key = select(scope), record = current || start(scope,key);
      return new Promise((resolve,reject) => {
        let timer = null, settled = false;
        const consumer = {finish(error,value) {
          if (settled) return;
          settled = true; if (timer !== null) cancel(timer);
          signal?.removeEventListener('abort',abort); record.consumers.delete(consumer);
          if (error || signal?.aborted || owner !== key) reject(error || aborted()); else resolve(value);
        }};
        function detach(error) {
          consumer.finish(error);
          if (!record.done && !record.consumers.size) stop(record);
        }
        function abort() { detach(aborted()); }
        record.consumers.add(consumer);
        signal?.addEventListener('abort',abort,{once:true});
        if (timeoutMs > 0) timer = schedule(() => detach(timeout()),timeoutMs);
      });
    },
    invalidate() { current = null; },
    clear() {
      for (const record of [...active]) stop(record);
      owner = null; current = null;
    },
  };
}
