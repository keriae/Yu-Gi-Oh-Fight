/** Display routing is local to each browser; the rule server stores the raw
 * preference. Explicit older courts never change when a menu theme changes. */
export const DUEL_SCENE_CHOICES = Object.freeze([
  {id:'theme-default',name:'随界面主题'},
  {id:'classic',name:'经典场地'},
  {id:'duel-city',name:'决斗都市'},
  {id:'battle-academy',name:'战斗学院'},
  {id:'ancient-egypt',name:'古埃及'},
  {id:'skyscraper',name:'摩天楼'},
  {id:'light-court',name:'星辉决斗庭',themes:['light']},
].map(item => Object.freeze(item)));

export function resolveDuelSceneId(theme, selected = 'theme-default') {
  if (selected === 'theme-default' || !DUEL_SCENE_CHOICES.some(item=>item.id===selected))
    return theme === 'light' ? 'light-court' : 'duel-city';
  // Keep a saved light-court preference for returning to light, but render a
  // supported court while classic is active.
  return selected === 'light-court' && theme !== 'light' ? 'duel-city' : selected;
}

export function duelSceneChoices({scenes = DUEL_SCENE_CHOICES, theme, selectedScene} = {}) {
  return scenes.flatMap(item => {
    const exclusive = item.id === 'light-court' || item.themes?.includes('light');
    if (!exclusive || !theme || theme === 'light') return [{...item}];
    if (item.id !== selectedScene) return [];
    return [{...item, disabled:true, name:item.name+'（清新专属 · 当前使用决斗都市）'}];
  });
}
