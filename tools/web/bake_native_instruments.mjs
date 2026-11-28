/** Bake the exact owned native bevel meshes once, rather than rebuilding
 * millions of floating point values on every browser scene mount. */
import fs from 'node:fs';
import crypto from 'node:crypto';
import {nativeInstrumentGeometryData} from '../../clients/web/duel-scene.js';
const directory=new URL('../../clients/web/assets/duel-scenes/',import.meta.url);fs.mkdirSync(directory,{recursive:true});
const chunks=[],dedup=new Map(),parts=[];let byteOffset=0;
for(let kind=0;kind<4;kind++)for(const part of nativeInstrumentGeometryData(kind)) {
  const attributes={};
  for(const [name,data] of Object.entries(part.attributes)) {
    const bytes=Buffer.from(data.array.buffer,data.array.byteOffset,data.array.byteLength),key=crypto.createHash('sha256').update(bytes).digest('hex');
    if(!dedup.has(key)){dedup.set(key,byteOffset);chunks.push(bytes);byteOffset+=bytes.length;}
    attributes[name]={offset:dedup.get(key),length:data.array.length,itemSize:data.itemSize};
  }
  parts.push({kind,name:part.name,attributes,sphere:{center:part.boundingSphere.center.toArray(),radius:part.boundingSphere.radius}});
}
fs.writeFileSync(new URL('native-instruments.bin',directory),Buffer.concat(chunks));
fs.writeFileSync(new URL('native-instruments.json',directory),JSON.stringify({schema:1,source:'DuelSceneGeometry/Surface native bevel profile',bytes:byteOffset,parts})+'\n');
process.stdout.write(`Baked ${parts.length} native parts, ${byteOffset} bytes\n`);
