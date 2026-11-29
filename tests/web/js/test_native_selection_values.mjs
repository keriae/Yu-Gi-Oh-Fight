/** Compare browser confirmation against real decoded OCG packets, the
 * shipping snapshot serializer and Prompt.encode, without account storage. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {nativeDuelSelectionStatus,nativeDuelSelectableActionIds} from '../../../clients/web/duel-ui.js';

const u32=value=>{const buffer=Buffer.alloc(4);buffer.writeUInt32LE(value);return buffer;};
const u16=value=>{const buffer=Buffer.alloc(2);buffer.writeUInt16LE(value);return buffer;};
const card=(index,value,tail='sum')=>Buffer.concat([u32([89631139,46986414,74677422][index%3]),Buffer.from([0,4,index]),tail==='sum'?u32(value):tail==='counter'?u16(value):Buffer.from([value])]);
const sum=(target,mandatory,optional,{exact=true,min=1,max=optional.length}={})=>Buffer.concat([Buffer.from([exact?0:1,0]),u32(target),Buffer.from([min,max,mandatory.length]),...mandatory.map((value,i)=>card(i,value)),Buffer.from([optional.length]),...optional.map((value,i)=>card(i+mandatory.length,value))]);
const tribute=(target,values,{cancelable=false}={})=>Buffer.concat([Buffer.from([0,cancelable?1:0,target,values.length,values.length]),...values.map((value,i)=>card(i,value,'tribute'))]);
const counters=(quantity,capacities)=>Buffer.concat([Buffer.from([0]),u16(1),u16(quantity),Buffer.from([capacities.length]),...capacities.map((value,i)=>card(i,value,'counter'))]);
const fixtures=[];
function add(name,kind,payload,selections){for(const ids of selections)fixtures.push({name,kind,payload:payload.toString('base64'),ids});}
add('exact mandatory alternatives',23,sum(8,[2|(4<<16)],[4,1],{max:2}),[['0'],['1'],['0','1'],[]]);
add('interior total has no valid alternative',23,sum(6,[2|(4<<16)],[3]),[['0']]);
add('upper alternative reaches exact target',23,sum(7,[2|(4<<16)],[3]),[['0']]);
add('threshold rejects redundant oversized material',23,sum(5,[3],[10,2],{exact:false,min:0}),[['0'],['1'],['0','1'],[]]);
add('mandatory-only threshold',23,sum(5,[6],[10],{exact:false,min:0}),[[],['0']]);
add('zero first packed value uses the second',23,sum(7,[],[4<<16,3],{min:2}),[['0','1']]);
add('fixed 32-bit material values need no huge bitset',23,sum(4000000000,[],[(0x80000000+2000000000), (0x80000000+2000000000)],{min:2}),[['0','1'],['0']]);
add('release value differs from card count',20,tribute(2,[1,2]),[['0'],['1'],['0','1']]);
add('cancel cannot be combined with a material',20,tribute(2,[1,2],{cancelable:true}),[['2'],['0','2']]);
add('counter distribution respects every card capacity',22,counters(3,[1,2]),[['0','0','0'],['0','1','1'],['1','1','1'],['0']]);
add('zero counter capacity cannot be selected',22,counters(1,[0,1]),[['0'],['1']]);
add('mixed alternative completions after each selected material',23,sum(9,[2|(4<<16)],[1|(3<<16),4,2|(6<<16),12],{max:2}),[[],['0'],['1'],['2'],['0','1'],['3']]);
add('exact count cannot finish using only a large single value',23,sum(7,[],[4<<16,3,7],{min:2,max:2}),[[],['0'],['2']]);

const python=String.raw`
import base64,itertools,json,sys
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import Prompt
from tests.web.python.resources import native_config,resource_config
catalog=Catalog(resource_config());engine=DuelEngine(native_config({'enforce_regulation':False}),catalog)
if not engine.available: raise RuntimeError(engine.error)
normals=[card['code'] for card in catalog.cards.values() if card['type']==0x11 and card['level']==4 and card['atk']>=1700 and not card['alias']][:14]
deck={'main':[code for code in normals for _ in range(3)][:40],'extra':[],'side':[]}
room=engine.create([{'id':'one','name':'One','deck':deck},{'id':'two','name':'Two','deck':deck}],settings={'seed':42})
results=[]
try:
 for index,entry in enumerate(json.load(sys.stdin)):
  prompt=Prompt(entry['kind'],base64.b64decode(entry['payload']),catalog);prompt.id='selection-values-'+str(index)
  engine.duels[room]['prompt']=prompt
  viewer=engine.duels[room]['players'][prompt.player]['id']
  public=engine.snapshot(room,viewer)['prompt']
  try: prompt.encode(entry['ids']);valid=True
  except ValueError: valid=False
  selectable=None
  if prompt.kind==23 and prompt.meta['exact']:
   allowed={str(value) for value in entry['ids']}
   ordinary=[action for action in prompt.actions if action.get('kind')!='cancel']
   allowed.update(action['id'] for action in prompt.actions if action.get('kind')=='cancel')
   for count in range(prompt.min,prompt.max+1):
    for group in itertools.combinations(ordinary,count):
     candidate=[action['id'] for action in group]
     if not set(map(str,entry['ids'])).issubset(candidate):continue
     try:prompt.encode(candidate)
     except ValueError:continue
     allowed.update(candidate)
   selectable=[action['id'] for action in prompt.actions if action['id'] in allowed]
  results.append({'name':entry['name'],'ids':entry['ids'],'prompt':public,'valid':valid,'selectable':selectable})
finally:engine.close()
print(json.dumps(results))
`;

test('browser sum, tribute and counter validity agrees with actual native packet/snapshot/response contracts',()=>{
  const run=spawnSync(process.env.YGO_TEST_PYTHON || 'python3',['-c',python],{cwd:fileURLToPath(new URL('../../../',import.meta.url)),input:JSON.stringify(fixtures),encoding:'utf8',maxBuffer:8*1024*1024});
  assert.equal(run.status,0,run.stderr);
  const cases=JSON.parse(run.stdout);assert.equal(cases.length,fixtures.length);
  for(const item of cases){
    const status=nativeDuelSelectionStatus(item.prompt,item.ids);
    assert.equal(status.valid,item.valid,`${item.name}: ${JSON.stringify(item.ids)} (${status.reason})`);
    assert.ok(status.detail,`${item.name} retains native numeric feedback`);
    if(item.selectable)assert.deepEqual(nativeDuelSelectableActionIds(item.prompt,item.ids),item.selectable,`${item.name} candidate completion after ${JSON.stringify(item.ids)}`);
  }
  const tributeCase=cases.find(item=>item.prompt.kind===20);assert.equal(tributeCase.prompt.min,1);assert.equal(tributeCase.prompt.tribute_min,2);
});
