import {publicResourceURL,cardImageURL} from './resource-cache.js';
/** FightClient.Decks: full construction, grouped copies and card reading. */
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const parts = [['main', '主卡组'], ['extra', '额外卡组'], ['side', '副卡组']];
const races = ['战士','魔法师','天使','恶魔','不死','机械','水','炎','岩石','鸟兽','植物','昆虫','雷','龙','兽','兽战士','恐龙','鱼','海龙','爬虫类','念动力','幻神兽','创造神','幻龙','电子界','幻想魔','魔导骑士','多头龙','超念动力','天界战士','银河','人造人'];
const typeLabels = {4:'通常',5:'效果',6:'融合',7:'仪式',8:'陷阱怪兽',9:'灵魂',10:'同盟',11:'二重',12:'调整',13:'同调',14:'衍生物',15:'极限',16:'速攻',17:'永续',18:'装备',19:'场地',20:'反击',21:'反转',22:'卡通',23:'超量',24:'灵摆',25:'特殊召唤',26:'连接'};
const linkArrows = [[0x40,'↖'],[0x80,'↑'],[0x100,'↗'],[0x8,'←'],[0x20,'→'],[0x1,'↙'],[0x2,'↓'],[0x4,'↘']];
const deckTypes = [['monster','怪兽',1],['spell','魔法',2],['trap','陷阱',4],['other','其他',0]];
const rarityRanks = {normal:0,shine:1,royal:2,gold:3,millennium:4};
export function normalizeDeckDisplayOrder(value) {
  return value === 'type-rarity' ? value : 'construction';
}
/** Display entries retain their physical positions for editor actions. */
export function deckDisplayGroups(codes, {order, cardForCode = () => null, rarityForCode = () => 'normal'} = {}) {
  const entries=(codes || []).map((code,index)=>({code,index}));
  if(normalizeDeckDisplayOrder(order) === 'construction')return [{type:null,label:null,cards:entries}];
  const groups=deckTypes.map(([type,label])=>({type,label,cards:[]}));
  for(const entry of entries) {
    const type=Number(cardForCode(entry.code)?.type)||0;
    const group=deckTypes.findIndex(([, ,mask])=>mask && (type & mask));
    groups[group<0?3:group].cards.push(entry);
  }
  for(const group of groups)group.cards.sort((a,b)=>(rarityRanks[rarityForCode(b.code)]||0)-(rarityRanks[rarityForCode(a.code)]||0)||a.index-b.index);
  return groups.filter(group=>group.cards.length);
}
export function renderDeckDisplayOrder(order, esc = escape) {
  const mode=normalizeDeckDisplayOrder(order);
  return `<label class="native-deck-display-order"><span>展示顺序</span><select data-deck-display-order aria-label="卡组展示顺序">${[['construction','核心轴 + 泛用'],['type-rarity','怪兽 / 魔法 / 陷阱']].map(([value,label])=>`<option value="${value}" ${mode===value?'selected':''}>${esc(label)}</option>`).join('')}</select></label>`;
}
function secondTypes(type) {
  const start=[], end=[], special=type & 0x68020c0;
  if ((special & 0xc0) === 0xc0) start.push('仪式');
  else for (let bit=4;bit<=26;bit++) if(special & 2**bit){start.push(typeLabels[bit]);break;}
  type &= ~special;
  if(type & 0x1000000){start.push('灵摆');type &= ~0x1000000;}
  if(type & 0x30){end.push(type & 0x10?'通常':'效果');type &= ~0x30;}
  if(type & 0x8000){start.push('极限');type &= ~0x8000;}
  for(let bit=4;bit<=26;bit++)if(type & 2**bit)start.push(typeLabels[bit]);
  return start.concat(end).filter(Boolean).length?start.concat(end).filter(Boolean):['通常'];
}
export function groupedCards(deck, {selected = 0, order, cardForCode, rarityForCode} = {}) {
  return parts.map(([part, label]) => {
    const cards = deck?.[part] || [];
    const entries=deckDisplayGroups(cards,{order,cardForCode,rarityForCode}).flatMap(group=>group.cards);
    return `<section class="native-deck-part"><header><h2>${label}</h2><span>${cards.length} 张</span></header>${cards.length ? `<div class="native-deck-card-grid">${[...new Set(entries.map(entry=>entry.code))].map(code => {
      const quantity = cards.filter(card => card === code).length;
      return `<button class="native-deck-card ${code === selected ? 'selected' : ''}" data-detail-inspect="${code}" data-code="${code}" data-quantity="${quantity}" aria-label="查看卡片 ${code}" aria-pressed="${code === selected}"><img src="${cardImageURL(code,{width:352})}" alt="卡片 ${code}" loading="lazy" decoding="async"><span>×${quantity}</span></button>`;
    }).join('')}</div>` : `<p class="muted">未配置${label}</p>`}</section>`;
  }).join('');
}
export function cardFacts(card, typeName = () => '', esc = escape) {
  const type=Number(card?.type)||0, label=value=>`<span>${esc(value)}</span>`, stat=value=>Number.isFinite(Number(value))&&Number(value)>=0?esc(value):'?', monster=type & 1;
  let facts, parameters;
  if(monster) {
    const attribute=['地','水','炎','风','光','暗','神'].filter((_,i)=>Number(card.attribute) & 2**i).map(label).join('/'), race=Math.abs(Number(card.race)||0), raceName=races.filter((_,i)=>Math.floor(race/2**i)%2===1).join('/')||'？？？';
    facts=`${attribute}${attribute?'  ':''}【${label(raceName+'族')}/${secondTypes(type).map(label).join('/')}】`;
    if(type & 0x4000000) {
      const marker=Number(card.link_marker ?? card.def)||0, arrows=linkArrows.filter(([bit])=>marker & bit).map(([,arrow])=>arrow), count=card.link_marker===undefined&&card.def===undefined?Number(card.level)||0:arrows.length;
      parameters=`LINK-${count}   ATK ${stat(card.atk)}<br>${label('连接箭头')} ${arrows.join(' ')||'—'}`;
    }else parameters=`${label(type & 0x800000?'阶级':'等级')} ${Number(card.level)||0}<br>ATK ${stat(card.atk)}   DEF ${stat(card.def)}`;
    if(type & 0x1000000)parameters+=`<br>${label('灵摆刻度')} ${Number(card.lscale ?? card.l_scale)||0} / ${Number(card.rscale ?? card.r_scale)||0}`;
  }else {
    const spell=type & 2, main=spell?'魔法':type & 4?'陷阱':typeName(type), sub=spell?type & 0x80000?'场地魔法':type & 0x10000?'速攻魔法':type & 0x20000?'永续魔法':type & 0x40000?'装备魔法':type & 0x80?'仪式魔法':'通常魔法':type & 4?type & 0x20000?'永续陷阱':type & 0x100000?'反击陷阱':'通常陷阱':'';
    facts=main?`【${label(main)}】`:'';parameters=sub?label(sub):'';
  }
  return {type:facts,parameters};
}
export function renderNativeInspector(card, {typeName, esc = escape} = {}) {
  if (!card) return '<div class="native-inspector-empty"><svg class="icon" viewBox="0 0 40 40" fill="none" stroke="currentColor" aria-hidden="true"><path d="M10.4 8.8H31.6V36H10.4Z M5.2 28V4H26" stroke-width="1.5"/><path d="M20.8 14.8 26.8 20.8 20.8 26.8 14.8 20.8Z" stroke-width="1.2"/></svg><span>构筑暂无卡片</span></div>';
  const facts = cardFacts(card, typeName, esc);
  return `<div class="native-inspector-reader" data-detail-reading="${card.code}" tabindex="0" aria-label="卡片效果"><h2 data-user-content>${esc(card.name)}</h2><div class="native-inspector-art"><img src="${cardImageURL(card.code)}" alt="${esc(card.name)}"></div><p class="native-inspector-type">${facts.type}</p><p class="native-inspector-parameters">${facts.parameters}</p><div class="native-inspector-effect-heading">卡片效果</div><p class="native-inspector-effect" data-user-content>${esc(card.desc || card.description)}</p></div><div class="native-inspector-actions"><button data-card="${card.code}">阅读完整卡文</button></div>`;
}
export function renderNativeDeckDetail(deck, {personal, current, origin = 'decks', selected = 0, card, typeName, esc = escape, counts, order, cardForCode, rarityForCode} = {}) {
  const cover = deck.cover ?? (deck.main?.[0] || 0);
  const inspector = card || !parts.some(([part]) => deck[part]?.length) ? renderNativeInspector(card,{typeName,esc}) : '<div class="loading">正在读取卡片…</div>';
  const academy = Boolean(deck.starter_hand?.length || deck.academy_id);
  const source = personal ? `<span>我的卡组</span> · ${deck.group ? `<span data-user-content>${esc(deck.group)}</span>` : '<span>默认分组</span>'}` : `<span>推荐</span> · <span>${deck.page === 'competitive' || origin === 'competitive' ? '竞技' : '经典'}</span> · <span>只读模板</span>`;
  const actions = origin === 'picker' ? '<button data-back-library>返回</button><button class="primary" data-select-picked-detail>选择这套卡组</button>' : personal ? `<button data-back-library>返回卡组</button><button data-select-detail ${current ? 'disabled' : ''}>${current ? '当前使用' : '设为当前'}</button><button class="native-detail-more" data-detail-more>更多</button><button class="primary" data-edit-detail>编辑卡组　→</button>` : '<button data-back-library>返回推荐</button><button class="primary" data-copy-academy>复制到我的　→</button>';
  return `<div class="native-deck-detail"><div class="page-heading"><h1 data-user-content>${esc(deck.name)}</h1>${renderDeckDisplayOrder(order,esc)}</div><div class="native-detail-workspace"><aside class="panel native-detail-inspector" id="deck-inspector">${inspector}</aside><div class="native-detail-cards" data-detail-cards-scroll>${groupedCards(deck,{selected,esc,order,cardForCode,rarityForCode})}</div><aside class="panel native-detail-summary"><img class="native-detail-cover" src="${publicResourceURL(`/card-art/${cover}?width=352`)}" alt="${esc(deck.name)}">${counts ? counts(deck) : ''}<div class="native-detail-summary-reader"><p class="native-detail-source muted">${source}</p>${deck.description ? `<div class="section-label">构筑思路</div><p data-user-content>${esc(deck.description)}</p>` : ''}${deck.tags?.length ? `<p class="muted native-detail-tags" data-user-content>${deck.tags.map(esc).join(' · ')}</p>` : ''}${academy ? '<div class="section-label">基础教程</div><p class="muted native-detail-tutorial-hint">教程使用同主题基础构筑，起手与当前推荐可能不同。</p><button data-guide>查看基础教程</button>' : ''}</div></aside></div><div class="native-detail-actions">${actions}</div></div>`;
}
/** Native CardDescription places the selected instance's current records
 * before its rules text. Catalog reads carry no instance records. */
export function renderNativeCardHints(card, esc = escape) {
  if(!Number(card?.code) || !Array.isArray(card.card_hints))return '';
  const text=card.card_hints.filter(hint=>typeof hint?.text==='string' && hint.text).map(hint=>esc(hint.text));
  return text.length?`<p class="native-card-hints" data-card-hints data-user-content>${text.join('<br>')}</p>`:'';
}
export function renderNativeCardDialog(card, {typeName, esc = escape} = {}) {
  const facts = cardFacts(card,typeName,esc);
  return `<div class="native-card-dialog"><h3 data-user-content>${esc(card.name)}</h3><div class="native-card-dialog-columns"><div class="native-card-dialog-facts"><img src="${cardImageURL(card.code)}" alt="${esc(card.name)}"><p>${facts.type}<br>${facts.parameters}</p></div><div class="native-card-dialog-effect"><div>卡片效果</div><div class="native-card-dialog-reading" data-card-reading="${card.code}" tabindex="0">${renderNativeCardHints(card,esc)}<p data-user-content>${esc(card.desc || card.description)}</p></div></div></div></div>`;
}
