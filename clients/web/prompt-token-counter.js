// Port of MDPro3.AI.PromptTokenCounter. The merge ranks are the same local
// o200k_base resource embedded by the Mac build, never a provider download.
export const PROMPT_TOKEN_ENCODING = "o200k_base";
const RESOURCE = "/api/ai/tokenizer";
const encoder = new TextEncoder();
let ranks = null, loading = null;

// Match .NET's Unicode whitespace rather than JavaScript's different \s set.
const whitespace = "\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const contraction = "(?:'[sSſ]|'[tT]|'[rR][eE]|'[vV][eE]|'[mM]|'[lL][lL]|'[dD])?";
const pieces = new RegExp(
  "[^\\r\\n\\p{L}\\p{N}]?[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}]*[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}]+" + contraction +
  "|[^\\r\\n\\p{L}\\p{N}]?[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}]+[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}]*" + contraction +
  "|\\p{N}{1,3}| ?[^" + whitespace + "\\p{L}\\p{N}]+[\\r\\n/]*|[" + whitespace + "]*[\\r\\n]+|[" + whitespace + "]+(?![^" + whitespace + "])|[" + whitespace + "]+",
  "gu",
);
function byteString(bytes) {
  let result = "";
  for (let start = 0; start < bytes.length; start += 4096)
    result += String.fromCharCode(...bytes.subarray(start, start + 4096));
  return result;
}
export function hasPromptTokenRanks() { return ranks !== null; }
export function setPromptTokenRanks(text) {
  if (typeof text !== "string" || text.length > 4 * 1024 * 1024)
    throw new Error("本地 Prompt tokenizer 资源无效，请更新页面和服务。");
  const parsed = new Map(), seen = new Set();
  for (const line of text.trimEnd().split("\n")) {
    const fields = line.trimEnd().split(" "), rank = Number(fields[1]);
    if (fields.length !== 2 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fields[0]) || !Number.isInteger(rank) || rank < 0 || rank >= 199998 || seen.has(rank))
      throw new Error("本地 Prompt tokenizer 资源无效，请更新页面和服务。");
    const bytes = atob(fields[0]);
    if (parsed.has(bytes)) throw new Error("本地 Prompt tokenizer 资源包含重复项。");
    parsed.set(bytes, rank); seen.add(rank);
  }
  if (parsed.size !== 199998 || Array.from({length: 256}, (_, byte) => String.fromCharCode(byte)).some(byte => !parsed.has(byte)))
    throw new Error("本地 Prompt tokenizer 资源不完整，请更新页面和服务。");
  ranks = parsed;
}
function cancelled(signal) {
  return signal?.reason instanceof Error ? signal.reason : new DOMException("模型请求已取消。", "AbortError");
}
export async function loadPromptTokenCounter(fetcher = globalThis.fetch, signal) {
  if (signal?.aborted) throw cancelled(signal);
  if (ranks) return;
  if (!loading) {
    loading = (async () => {
      const response = await fetcher(RESOURCE, {credentials: "omit", cache: "force-cache", redirect: "error"});
      if (!response.ok) throw new Error("本地 Prompt tokenizer 资源无法加载，请更新页面和服务。");
      setPromptTokenRanks(await response.text());
    })().catch(() => {
      throw new Error("本地 Prompt tokenizer 资源无法加载，请更新页面和服务后重试。");
    }).finally(() => { loading = null; });
  }
  if (!signal) return loading;
  // Loading is shared by both AI seats. Cancelling one decision must not abort
  // the resource load needed by the other seat or by a later retry.
  return new Promise((resolve, reject) => {
    const stop = () => { signal.removeEventListener("abort", stop); reject(cancelled(signal)); };
    signal.addEventListener("abort", stop, {once: true});
    if (signal.aborted) return stop();
    loading.then(() => { signal.removeEventListener("abort", stop); signal.aborted ? reject(cancelled(signal)) : resolve(); }, error => { signal.removeEventListener("abort", stop); reject(error); });
  });
}
class Heap {
  items = [];
  before(a, b) { return a.rank < b.rank || (a.rank === b.rank && a.index < b.index); }
  push(item) {
    let index = this.items.length; this.items.push(item);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.before(item, this.items[parent])) break;
      this.items[index] = this.items[parent]; index = parent;
    }
    this.items[index] = item;
  }
  pop() {
    const result = this.items[0], last = this.items.pop();
    if (!this.items.length) return result;
    let index = 0;
    while (index * 2 + 1 < this.items.length) {
      let child = index * 2 + 1;
      if (child + 1 < this.items.length && this.before(this.items[child + 1], this.items[child])) child++;
      if (!this.before(this.items[child], last)) break;
      this.items[index] = this.items[child]; index = child;
    }
    this.items[index] = last; return result;
  }
}
function countPiece(text) {
  const piece = byteString(encoder.encode(text));
  if (ranks.has(piece)) return 1;
  const length = piece.length, next = new Int32Array(length), previous = new Int32Array(length), end = new Int32Array(length), heap = new Heap();
  const offer = index => {
    if (index < 0 || !end[index] || next[index] >= length) return;
    const right = next[index], rank = ranks.get(piece.slice(index, end[right]));
    if (rank !== undefined) heap.push({index, next: right, end: end[index], nextEnd: end[right], rank});
  };
  for (let i = 0; i < length; i++) { next[i] = i + 1; previous[i] = i - 1; end[i] = i + 1; }
  for (let i = 0; i < length - 1; i++) offer(i);
  let count = length;
  while (heap.items.length) {
    const pair = heap.pop(), left = pair.index, right = pair.next;
    if (end[left] !== pair.end || next[left] !== right || end[right] !== pair.nextEnd) continue;
    end[left] = end[right]; next[left] = next[right]; end[right] = 0;
    if (next[left] < length) previous[next[left]] = left;
    count--; offer(previous[left]); offer(left);
  }
  return count;
}
export function countPromptTokens(text) {
  if (text === null || text === undefined || text === "") return 0;
  if (typeof text !== "string") throw new Error("Prompt tokenizer 输入必须为文字。");
  if (!ranks) throw new Error("本地 Prompt tokenizer 尚未加载。");
  let count = 0, consumed = 0;
  pieces.lastIndex = 0;
  for (const match of text.matchAll(pieces)) {
    if (match.index > consumed) count += encoder.encode(text.slice(consumed, match.index)).length;
    count += countPiece(match[0]); consumed = match.index + match[0].length;
  }
  if (consumed < text.length) count += encoder.encode(text.slice(consumed)).length;
  return count;
}
