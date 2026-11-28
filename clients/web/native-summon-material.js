/** The publisher's ParticleRing fragment, not a generic radial fallback.
 * Advance_s1 Shader object 7534208208988684205, Metal platform 14:
 * LZ4 compressedBlob offset 0, compressedLength 4140, decodedLength 26060.
 * Special_s1/Xyz_s1 use a second blob (3684 compressed, 13888 decoded)
 * whose first forward fragment is byte-for-byte identical.
 * The first forward fragment's lines 37–81 contain the emission/profile;
 * lines 82–114 contain depth fading, disabled for the supported materials.
 */
export const NATIVE_SUMMON_RING_SOURCE = Object.freeze({
  shader: 'VFX_Shader/Particle/fxs_ParticleRing_01_v14_b',
  compressedSha256: 'acdcd9320f97489d3d1af7f4b6b414cce3426a1380dc8c80a6600f37248ea7b1',
  decodedSha256: 'bc9343e2c3dadfba73436f393980af72940486d369563d5e557bff101efb12ae',
  programs: Object.freeze([
    Object.freeze({
      compressedSha256: 'acdcd9320f97489d3d1af7f4b6b414cce3426a1380dc8c80a6600f37248ea7b1',
      decodedSha256: 'bc9343e2c3dadfba73436f393980af72940486d369563d5e557bff101efb12ae',
    }),
    Object.freeze({
      compressedSha256: 'ffd34aeccfbc9324a6d6890d1c844ff82f63d65edc63277a834cb1e5d23b5cd8',
      decodedSha256: 'cb9a16798f9f704f3f7a70c24cc212b38e61a8430dd3c24d9eefdc4572c54e3d',
    }),
  ]),
  fragmentSha256: 'f4030370dd40fedc59d542a75ffc82246bd41e793b4e3701f3a31dd29e29035f',
});

const FLOATS = ['_Animator_Alpha', '_Radial_Scale', '_BaseBlur', '_Alpha',
  '_Alphapow', '_Emission_truth_on', '_RING_ON', '_RING_Radial', '_RING_Blur',
  '_Step', '_Step_Minus', '_Step_Slider'];
const COLORS = ['_Emission', '_Emission_truth'];

/** Depth-dependent soft particles and vertex camera offsets need their
 * native inputs. Do not silently substitute either with an unmodified ring. */
export function nativeSummonRingSupported(layer) {
  const properties = layer?.native_properties, floats = properties?.floats,
    colors = properties?.colors;
  return layer?.shader === 'native-ring' &&
    layer.native_shader === NATIVE_SUMMON_RING_SOURCE.shader &&
    NATIVE_SUMMON_RING_SOURCE.programs.some(program =>
      layer.native_shader_blob_sha256 === program.compressedSha256) &&
    floats?._Soft_Particle === 0 && floats?._Camera_Offset === 0 &&
    FLOATS.every(name => Number.isFinite(floats[name])) &&
    COLORS.every(name => Array.isArray(colors?.[name]) && colors[name].length === 4 &&
      colors[name].every(Number.isFinite));
}

const DECLARATIONS = `
varying vec2 nativeSummonRingUv;
${FLOATS.map(name => `uniform float ${name};`).join('\n')}
${COLORS.map(name => `uniform vec4 ${name};`).join('\n')}
`;

/** Algebra follows the decoded Metal forward fragment, in its original
 * order. RGB uses the unclamped profile; only opacity is saturated/powered.
 * Emission_truth has an explicit linear-to-sRGB branch in the source. */
export const NATIVE_SUMMON_RING_FRAGMENT = `
vec3 nativeRingTruthPower = exp2(log2(abs(_Emission_truth.rgb)) * vec3(0.416666657));
nativeRingTruthPower = nativeRingTruthPower * vec3(1.05499995) + vec3(-0.0549999997);
vec3 nativeRingTruthLow = _Emission_truth.rgb * vec3(12.9232101);
vec3 nativeRingTruth = vec3(
  _Emission_truth.r <= 0.00313080009 ? nativeRingTruthLow.r : nativeRingTruthPower.r,
  _Emission_truth.g <= 0.00313080009 ? nativeRingTruthLow.g : nativeRingTruthPower.g,
  _Emission_truth.b <= 0.00313080009 ? nativeRingTruthLow.b : nativeRingTruthPower.b
);
vec3 nativeRingEmission = _Emission_truth_on != 0.0 ? nativeRingTruth : _Emission.rgb;
vec2 nativeRingCentered = nativeSummonRingUv + vec2(-0.5);
float nativeRingRadius = sqrt(dot(nativeRingCentered, nativeRingCentered));
nativeRingRadius = nativeRingRadius + nativeRingRadius;
float nativeRingScaled = nativeRingRadius * _Radial_Scale;
float nativeRingOuter = exp2(log2(abs(nativeRingScaled)) * _BaseBlur);
nativeRingOuter = -nativeRingOuter + 1.0;
bool nativeRingPastStep = nativeRingRadius >= _Step_Slider;
float nativeRingInner = nativeRingScaled * (-_RING_Radial + 1.0);
nativeRingInner = exp2(log2(abs(nativeRingInner)) * _RING_Blur);
nativeRingInner = min(nativeRingInner, 1.0);
nativeRingInner = _Step != 0.0 ? (nativeRingPastStep ? 1.0 : 0.0) : nativeRingInner;
nativeRingInner = _RING_ON != 0.0 ? nativeRingInner : 1.0;
float nativeRingProfile = min(nativeRingOuter, nativeRingInner);
nativeRingProfile = _Step_Minus != 0.0
  ? min(nativeRingProfile, nativeRingPastStep ? 0.0 : 1.0) : nativeRingProfile;
nativeRingProfile = nativeRingProfile + nativeRingProfile;
diffuseColor.rgb = nativeRingEmission * diffuseColor.rgb * nativeRingProfile;
float nativeRingAlpha = clamp(nativeRingProfile * _Alpha, 0.0, 1.0);
nativeRingAlpha = exp2(log2(nativeRingAlpha) * _Alphapow);
diffuseColor.a = nativeRingAlpha * diffuseColor.a * _Animator_Alpha;
`;

/** Configure the existing MeshBasicMaterial so its color/opacity continue
 * to carry the sampled native particle COLOR0. The caller owns the original
 * blend, cull, depth state and disposal, exactly as for textured particles. */
export function configureNativeSummonMaterial(material, layer) {
  if (!material || !nativeSummonRingSupported(layer)) return false;
  const properties = layer.native_properties, uniforms = {};
  for (const name of FLOATS) uniforms[name] = {value: properties.floats[name]};
  for (const name of COLORS) uniforms[name] = {value: properties.colors[name].slice()};
  material.map = null;
  material.toneMapped = false;
  material.fog = false;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'varying vec2 nativeSummonRingUv;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>',
      '#include <uv_vertex>\nnativeSummonRingUv = uv;');
    shader.fragmentShader = DECLARATIONS + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
      NATIVE_SUMMON_RING_FRAGMENT);
    // The original Metal fragment already specifies the emitted RGB. In
    // particular, applying another sRGB conversion would alter truth mode.
    for (const name of ['tonemapping_fragment', 'colorspace_fragment', 'fog_fragment'])
      shader.fragmentShader = shader.fragmentShader.replace(`#include <${name}>`, '');
  };
  material.customProgramCacheKey = () => `native-summon-ring-${NATIVE_SUMMON_RING_SOURCE.fragmentSha256}`;
  material.userData.nativeSummonShader = NATIVE_SUMMON_RING_SOURCE.shader;
  material.needsUpdate = true;
  return true;
}
