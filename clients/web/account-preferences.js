/** Account preference writes are ordered and confirmed by the server. */
const copy = value => JSON.parse(JSON.stringify(value));
const abort = () => Object.assign(new Error("登录状态已改变"), {name:"AbortError"});

function mergePatch(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    target[key] = key === "client_settings" ? {...target[key], ...copy(value)} : copy(value);
  }
  return target;
}

/** Serialise writes per login, so old selections cannot overwrite newer ones. */
export function createAccountPreferenceWriter({account, send, commit, snapshot=()=>({})}) {
  const queues = new Map();
  return async (patch,{request:customRequest,partial=false,optimistic=false}={}) => {
    const owner = account();
    if (!owner) throw new Error("请先登录账号");
    const queue = queues.get(owner) || {tail:Promise.resolve(), pending:[], confirmed:copy(snapshot())};
    queues.set(owner, queue);
    const entry = {patch:copy(patch)};
    queue.pending.push(entry);
    const paint = () => {
      const current=copy(queue.confirmed);
      for(const pending of queue.pending)mergePatch(current,pending.patch);
      if(account()===owner)commit(current);
      return current;
    };
    if(optimistic)paint();
    const request = queue.tail.catch(() => {}).then(async () => {
      if (account() !== owner) throw abort();
      const saved = await (customRequest ? customRequest() : send(entry.patch));
      if (account() !== owner) throw abort();
      queue.confirmed=partial?mergePatch(copy(queue.confirmed),saved):copy(saved);
      queue.pending=queue.pending.filter(item=>item!==entry);
      return paint();
    });
    queue.tail = request;
    try {return await request;}
    catch(error) {
      queue.pending=queue.pending.filter(item=>item!==entry);
      paint();
      throw error;
    }
    finally {
      queue.pending = queue.pending.filter(item => item !== entry);
      if (!queue.pending.length) queues.delete(owner);
    }
  };
}
