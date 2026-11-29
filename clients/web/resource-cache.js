/** Public resource URLs follow the installed resource revision across reloads. */
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const contentVersion = value => typeof value === 'string' && /^[a-f0-9]{12,64}$/.test(value);
const publicAPIs = new Set(['/api/config','/api/cache-manifest','/api/academy','/api/puzzles',
  '/api/appearance','/api/settings/resources','/api/catalog','/api/banlist']);
const publicCatalogs=new Set(['/api/academy','/api/puzzles','/api/appearance','/api/settings/resources']);
const localURL = path => {
  if(typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\\\u0000-\u001f]/.test(path))return null;
  try{return new URL(path,'https://resources.invalid');}catch{return null;}
};
const allowed = path => publicAPIs.has(path) || /^\/api\/cards\/\d+$/.test(path) ||
  /^\/(?:assets|appearance|settings-resource)\//.test(path) || /^\/(?:card-image|card-art|card-video)\/\d+$/.test(path);

export function createPublicResourceCache() {
  let revision=null,assets=new Map(),apiVersions=new Map(),cardLanguage=null,cardStyle=null;
  function configure(manifest,settings={}) {
    if(manifest!==undefined) {
      revision=digest(manifest?.revision)?manifest.revision:null;assets=new Map();apiVersions=new Map();
      if(revision && manifest.assets && typeof manifest.assets==='object' && !Array.isArray(manifest.assets))
        for(const [path,version] of Object.entries(manifest.assets)) {
          const url=localURL(path);
          if(url && url.pathname===path && allowed(path) && !path.startsWith('/api/') && digest(version))assets.set(path,version);
        }
      if(revision && manifest.api_versions && typeof manifest.api_versions==='object' && !Array.isArray(manifest.api_versions))
        for(const [path,version] of Object.entries(manifest.api_versions))
          if(publicCatalogs.has(path) && digest(version))apiVersions.set(path,version);
    }
    if(Object.hasOwn(settings,'cardLanguage'))cardLanguage=typeof settings.cardLanguage==='string'?settings.cardLanguage:null;
    if(Object.hasOwn(settings,'cardStyle'))cardStyle=typeof settings.cardStyle==='string'?settings.cardStyle:null;
  }
  function resourceURL(path) {
    const url=localURL(path);if(!url || !allowed(url.pathname))return path;
    if(url.pathname==='/api/config' || url.pathname==='/api/cache-manifest') {
      url.searchParams.delete('rv');url.searchParams.delete('v');
      return url.pathname+url.search+url.hash;
    }
    if(!revision)return path;
    const variant=[...url.searchParams.keys()].some(name=>name!=='rv' && name!=='v'),
      version=assets.get(url.pathname) || (!variant?apiVersions.get(url.pathname):null);
    if(version) {url.searchParams.set('v',version);url.searchParams.delete('rv');}
    else if(!url.pathname.startsWith('/api/') && contentVersion(url.searchParams.get('v')))url.searchParams.delete('rv');
    else {url.searchParams.delete('v');url.searchParams.set('rv',revision);}
    return url.pathname+url.search+url.hash;
  }
  function imageURL(codeOrPath,{width,locale=cardLanguage,style=cardStyle}={}) {
    const path=typeof codeOrPath==='string' && codeOrPath.startsWith('/')?codeOrPath:`/card-image/${Number(codeOrPath)}`,
      url=localURL(path);
    if(!url || !/^\/card-image\/\d+$/.test(url.pathname))return path;
    const previous={locale:url.searchParams.get('locale'),style:url.searchParams.get('style')||'OCG_TCG',width:url.searchParams.get('width')||'704'};
    if(locale!=null)url.searchParams.set('locale',locale);
    if(style!=null)url.searchParams.set('style',style);
    if(width!=null)url.searchParams.set('width',String(width));
    if(previous.locale!==url.searchParams.get('locale') || previous.style!==(url.searchParams.get('style')||'OCG_TCG') ||
        previous.width!==(url.searchParams.get('width')||'704'))url.searchParams.delete('v');
    // Match the first rendered source to the preference pass without discarding
    // other query parameters or the explicit full-size/thumbnail distinction.
    const query=new URLSearchParams();
    for(const name of ['locale','style','width'])if(url.searchParams.has(name))query.set(name,url.searchParams.get(name));
    for(const [name,value] of url.searchParams)if(!['locale','style','width'].includes(name))query.append(name,value);
    url.search=query.toString();return resourceURL(url.pathname+url.search+url.hash);
  }
  return {configure,publicResourceURL:resourceURL,cardImageURL:imageURL};
}

let resolveStoredURL = value => value, resolveOriginalURL = value => value;
export function setResourceURLResolver(resolve, original) {
  resolveStoredURL = typeof resolve === 'function' ? resolve : value => value;
  resolveOriginalURL = typeof original === 'function' ? original : value => value;
}
export const originalResourceURL = value => resolveOriginalURL(value);
const resources=createPublicResourceCache();
export const configureResourceCache=(manifest,settings)=>resources.configure(manifest,settings);
export const publicResourceURL=path=>resolveStoredURL(resources.publicResourceURL(originalResourceURL(path)));
export const cardImageURL=(codeOrPath,options)=>resolveStoredURL(resources.cardImageURL(originalResourceURL(codeOrPath),options));
