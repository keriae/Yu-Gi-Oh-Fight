/** XYZTrailFieldCard01's core ribbon fragment from Built-in/shaders.
 * Its two deterministic emitters use the original ribbon geometry data;
 * this module supplies XYZInMesh01's view-space noise/color equations. */
export const NATIVE_XYZ_CORE_SOURCE = Object.freeze({
  shader: 'TimelineShader/InGame/Summon/Xyz/XYZInMesh01',
  compressedSha256: '06d7bd89c835b41886e7c9337221ab6391ba5924dc8324797827ecd356a99c30',
  decodedSha256: 'c25ad428045132e9470badfe871b7e3d59c4b5231f70394df4c0f747fbce6d8c',
  fragmentSha256: 'd45cb2f246f59e135584c013ad8a24895dc567d976606790a4eb22ea5acb6acb',
});

export function nativeXyzCoreSupported(descriptor) {
  const shader=descriptor?.shader,floats=shader?.floats,colors=shader?.colors;
  return shader?.kind==='xyz-core' && shader.name===NATIVE_XYZ_CORE_SOURCE.shader &&
    shader.compressedSha256===NATIVE_XYZ_CORE_SOURCE.compressedSha256 &&
    ['_PositionOffset','_PositionScaling','_CellDensity01','_CellDensity02','_ScrollSpeed'].every(name=>floats?.[name]===0) &&
    floats?._PositionA===0 && floats?._PositionB===.5 && floats?._PositionC===1 &&
    ['_ColorA','_ColorB','_ColorC','_TilingAndOffset'].every(name=>Array.isArray(colors?.[name]) &&
      colors[name].length===4 && colors[name].every(Number.isFinite));
}

const DECLARATIONS=`
varying vec2 nativeXyzUv;
varying vec2 nativeXyzView;
uniform sampler2D nativeXyzTexture;
uniform float nativeXyzTime;
uniform vec4 nativeXyzColorA;
uniform vec4 nativeXyzColorB;
uniform vec4 nativeXyzColorC;
uniform vec4 nativeXyzTextureST;

float nativeXyzHash(vec2 p) {
  return fract(sin(dot(p,vec2(12.9898005,78.2330017)))*43758.5469);
}
float nativeXyzValueNoise(vec2 p) {
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.0-2.0*f);
  float a=nativeXyzHash(i),b=nativeXyzHash(i+vec2(1.0,0.0));
  float c=nativeXyzHash(i+vec2(0.0,1.0)),d=nativeXyzHash(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
}
float nativeXyzSimpleNoise(vec2 p) {
  return nativeXyzValueNoise(p*39.9000015)*.125+
    nativeXyzValueNoise(p*19.9500008)*.25+
    nativeXyzValueNoise(p*9.97500038)*.5;
}
vec2 nativeXyzGradientDirection(vec2 p) {
  p=mod(p,289.0);
  float x=mod((34.0*p.x+1.0)*p.x,289.0)+p.y;
  x=mod((34.0*x+1.0)*x,289.0);
  x=fract(x*.024390243)*2.0-1.0;
  return normalize(vec2(x-floor(x+.5),abs(x)-.5));
}
float nativeXyzGradientNoise(vec2 p) {
  vec2 i=floor(p),f=fract(p);
  float a=dot(nativeXyzGradientDirection(i),f);
  float b=dot(nativeXyzGradientDirection(i+vec2(0.0,1.0)),f-vec2(0.0,1.0));
  float c=dot(nativeXyzGradientDirection(i+vec2(1.0,0.0)),f-vec2(1.0,0.0));
  float d=dot(nativeXyzGradientDirection(i+vec2(1.0,1.0)),f-vec2(1.0,1.0));
  f=f*f*f*(f*(f*6.0-15.0)+10.0);
  return mix(mix(a,b,f.y),mix(c,d,f.y),f.x)+.5;
}
float nativeXyzZeroDensityAlpha() {
  float nearest=8.0;
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++) {
    vec2 cell=vec2(float(x),float(y));
    vec2 random=fract(sin(vec2(dot(cell,vec2(47.6300011,89.9800034)),
      dot(cell,vec2(15.2700005,99.4100037)))))*2.0;
    vec2 offset=vec2(sin(random.x),cos(random.y))*.5+cell+.5;
    nearest=min(nearest,length(offset));
  }
  float alpha=clamp(nearest*10.0,0.0,1.0);
  return alpha*alpha*(3.0-2.0*alpha);
}
vec3 nativeXyzGamma(vec3 color) {
  vec3 low=color*12.9232101;
  vec3 high=exp2(log2(max(abs(color),vec3(1e-30)))*.416666657)*1.05499995-.0549999997;
  return vec3(color.r<=.00313080009?low.r:high.r,
    color.g<=.00313080009?low.g:high.g,color.b<=.00313080009?low.b:high.b);
}
`;

/** The source combines three-octave value noise and gradient noise in
 * negative camera XY, then blends the original three material colors.
 * For this material, PositionScaling/Offset and both CellDensity values
 * are zero: its alpha Voronoi expression evaluates at the zero-density
 * origin. The original nine-cell calculation stays intact below. */
export const NATIVE_XYZ_CORE_FRAGMENT=`
vec2 nativeXyzScreen=nativeXyzView*.200000003;
float nativeXyzScroll=fract(nativeXyzTime*.5);
float nativeXyzNoise=clamp(nativeXyzSimpleNoise(nativeXyzScreen-vec2(nativeXyzScroll))*1.07000005+
  nativeXyzGradientNoise((nativeXyzScreen+vec2(nativeXyzScroll))*10.0)*.370000005,0.0,.980000019);
vec3 nativeXyzAB=mix(nativeXyzGamma(nativeXyzColorA.rgb),nativeXyzGamma(nativeXyzColorB.rgb),clamp(nativeXyzNoise*2.0,0.0,1.0));
vec3 nativeXyzColor=mix(nativeXyzAB,nativeXyzGamma(nativeXyzColorC.rgb),clamp((nativeXyzNoise-.5)*2.0,0.0,1.0));
vec4 nativeXyzTexel=texture2D(nativeXyzTexture,nativeXyzUv*nativeXyzTextureST.xy+nativeXyzTextureST.zw);
diffuseColor.rgb*=nativeXyzColor*nativeXyzTexel.rgb;
diffuseColor.a*=nativeXyzTexel.a*nativeXyzZeroDensityAlpha();
`;

export function configureNativeXyzCoreMaterial(material,descriptor) {
  if(!material || !nativeXyzCoreSupported(descriptor))return false;
  const colors=descriptor.shader.colors,uniforms={
    nativeXyzTexture:{value:material.map},nativeXyzTime:{value:0},
    nativeXyzColorA:{value:colors._ColorA.slice()},nativeXyzColorB:{value:colors._ColorB.slice()},
    nativeXyzColorC:{value:colors._ColorC.slice()},nativeXyzTextureST:{value:colors._TilingAndOffset.slice()},
  };
  material.map=null;material.toneMapped=false;material.fog=false;
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,uniforms);
    shader.vertexShader='varying vec2 nativeXyzUv;\nvarying vec2 nativeXyzView;\n'+shader.vertexShader;
    shader.vertexShader=shader.vertexShader.replace('#include <uv_vertex>',
      '#include <uv_vertex>\nnativeXyzUv=uv;');
    shader.vertexShader=shader.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\nnativeXyzView=projectionMatrix[3][3]==0.0?-mvPosition.xy:vec2(0.0);');
    shader.fragmentShader=DECLARATIONS+shader.fragmentShader;
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',NATIVE_XYZ_CORE_FRAGMENT);
    for(const name of ['tonemapping_fragment','colorspace_fragment','fog_fragment'])
      shader.fragmentShader=shader.fragmentShader.replace(`#include <${name}>`,'');
  };
  material.customProgramCacheKey=()=>`native-xyz-core-${NATIVE_XYZ_CORE_SOURCE.fragmentSha256}`;
  material.userData.nativeXyzUniforms=uniforms;
  material.userData.nativeXyzShader=NATIVE_XYZ_CORE_SOURCE.shader;
  material.needsUpdate=true;
  return true;
}

export function updateNativeXyzCoreMaterial(material,elapsed) {
  const time=material?.userData.nativeXyzUniforms?.nativeXyzTime;
  if(!time)return false;
  time.value=Math.max(0,Number(elapsed)||0)/1000;
  return true;
}
