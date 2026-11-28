/** Read actual GPU pixels after card movement, face changes and live callbacks. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

const client=fileURLToPath(new URL('../../../clients/web/',import.meta.url));

test('every AA mode removes previous card poses and supports dynamic faces on the GPU', {timeout:30000}, async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-antialias-pixels-')),
    fixture=path.join(temp,'pixels.html');
  const source=`<!doctype html><html><body><pre id="antialias-pixels"></pre><script type="module">
import * as THREE from ${JSON.stringify(pathToFileURL(path.join(client,'lib/three/three.module.min.js')).href)};
import {mountNativeDuelAntialias} from ${JSON.stringify(pathToFileURL(path.join(client,'native-duel-antialias.js')).href)};
const output=document.querySelector('#antialias-pixels'),results=[];
try {
  const renderer=new THREE.WebGLRenderer({alpha:false,antialias:false,preserveDrawingBuffer:true});
  renderer.setSize(256,128);renderer.setPixelRatio(1);renderer.autoClear=false;
  renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.setClearColor(0x0000ff,1);
  const scene=new THREE.Scene(),background=new THREE.Scene(),camera=new THREE.OrthographicCamera(-2,2,1,-1,.1,10),
    backgroundCamera=new THREE.OrthographicCamera(-1,1,1,-1,0,2);
  camera.position.z=5;
  const backdrop=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.MeshBasicMaterial({color:0x0000ff,depthTest:false,depthWrite:false}));
  background.add(backdrop);
  const front=new THREE.DataTexture(new Uint8Array([255,0,0,255]),1,1),back=new THREE.DataTexture(new Uint8Array([0,255,0,255]),1,1);
  front.needsUpdate=true;back.needsUpdate=true;
  const card=new THREE.Mesh(new THREE.PlaneGeometry(.6,.9),new THREE.MeshBasicMaterial({map:front}));scene.add(card);
  const gl=renderer.getContext(),pixel=x=>{const value=new Uint8Array(4);gl.readPixels(x,64,1,1,gl.RGBA,gl.UNSIGNED_BYTE,value);return [...value];};
  const sameColor=(actual,expected)=>expected.every((value,index)=>Math.abs(actual[index]-value)<=2);
  for(let mode=0;mode<=5;mode++) {
    card.position.x=-1;card.material.map=front;
    const aa=mountNativeDuelAntialias(renderer,scene,camera,background,backgroundCamera,mode);
    try {
      for(let frame=0;frame<18;frame++)aa.render(.016);
      if(!sameColor(pixel(64),[255,0,0,255]))throw new Error('Mode '+mode+' did not render the initial card');
      for(let frame=0;frame<8;frame++) {
        card.position.x=frame%2===0?1:-1;aa.render(.016);
        const current=card.position.x===1?192:64,previous=current===192?64:192;
        if(!sameColor(pixel(previous),[0,0,255,255]))throw new Error('Mode '+mode+' retained a previous moving card pose: '+pixel(previous));
        if(!sameColor(pixel(current),[255,0,0,255]))throw new Error('Mode '+mode+' did not display the current moving card');
      }
      for(let frame=0;frame<18;frame++)aa.render(.016);
      if(front.version!==back.version)throw new Error('Texture fixture versions must match');
      const version=card.material.version;card.material.map=back;aa.render(.016);
      if(card.material.version!==version)throw new Error('Only the texture identity should change');
      if(!sameColor(pixel(64),[0,255,0,255]))throw new Error('Mode '+mode+' retained the previous face after a same-version texture change: '+pixel(64));
      for(let frame=0;frame<18;frame++)aa.render(.016);
      // This callback changes the image after the temporal snapshot, and a
      // completed TAA history would otherwise stop drawing the scene at all.
      let liveFace=front;card.onBeforeRender=()=>{card.material.map=liveFace;};
      aa.render(.016,{isDynamic:true});
      if(!sameColor(pixel(64),[255,0,0,255]))throw new Error('Mode '+mode+' froze a live render callback: '+pixel(64));
      liveFace=back;aa.render(.016,{isDynamic:true});
      if(!sameColor(pixel(64),[0,255,0,255]))throw new Error('Mode '+mode+' retained the previous live card face: '+pixel(64));
      card.onBeforeRender=()=>{};
      results.push({mode,previousPoseCleared:true,currentFace:true,dynamicFace:true});
    } finally {aa.dispose();}
  }
  renderer.dispose();renderer.forceContextLoss();
  output.textContent=JSON.stringify(results);
} catch(error) {output.textContent=JSON.stringify([{error:error.message}]);}
</script></body></html>`;
  try {
    fs.writeFileSync(fixture,source);
    const html=await dumpChromiumDOM(fixture,{
      resultId:'antialias-pixels',signal:t.signal,timeout:25000,
      spawnBrowser:(binary,args,options)=>spawn(binary,[...args.filter(value=>value!=='--disable-gpu'),
        '--use-angle=swiftshader','--enable-unsafe-swiftshader'],options),
    });
    const measured=JSON.parse(html.match(/<pre\b[^>]*\bid="antialias-pixels"[^>]*>(.*?)<\/pre>/s)[1]);
    assert.deepEqual(measured,Array.from({length:6},(_,mode)=>({mode,previousPoseCleared:true,currentFace:true,dynamicFace:true})));
  } finally {fs.rmSync(temp,{recursive:true,force:true});}
});
