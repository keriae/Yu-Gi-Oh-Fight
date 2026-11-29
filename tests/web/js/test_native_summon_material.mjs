import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_SUMMON_LANDING} from '../../../clients/web/assets/mac-duel-effects/summon-landing-data.js';
import {configureNativeSummonMaterial, nativeSummonRingSupported,
  NATIVE_SUMMON_RING_FRAGMENT, NATIVE_SUMMON_RING_SOURCE} from '../../../clients/web/native-summon-material.js';

const original = (category, name) => {
  const layer = NATIVE_SUMMON_LANDING.categories[category].find(entry => entry.name === name);
  assert.ok(layer, `${category}/${name} exists in the publisher export`);
  return structuredClone(layer);
};
const close = (actual, expected) => actual.forEach((value, index) =>
  assert.ok(Math.abs(value - expected[index]) < 1e-9, `${index}: ${value} != ${expected[index]}`));

/** Execute the emitted GLSL arithmetic, independent of its ring equations.
 * This small expression interpreter accepts only the scalar/vector operators
 * used here. Fixed expected pixels below were evaluated from decoded Metal,
 * rather than regenerated from the Web formula under test. GPU compilation
 * and rasterization have their separate real-browser regression. */
function fragmentPixel(layer, uv, particle = [.25, .5, .75, .4]) {
  const values = {...layer.native_properties.floats, ...layer.native_properties.colors,
    nativeSummonRingUv: uv, diffuseColor: particle.slice()};
  const vector = (a, b, operation) => Array.isArray(a) || Array.isArray(b)
    ? Array.from({length: Array.isArray(a) ? a.length : b.length}, (_, i) =>
      operation(Array.isArray(a) ? a[i] : a, Array.isArray(b) ? b[i] : b)) : operation(a, b);
  const unary = (value, operation) => Array.isArray(value) ? value.map(operation) : operation(value);
  const swizzle = (value, fields) => fields.length === 1 ? value['rgba'.indexOf(fields)]
    : Array.from(fields, field => value['rgba'.indexOf(field)]);
  const functions = {
    abs: value => unary(value, Math.abs), log2: value => unary(value, Math.log2),
    exp2: value => unary(value, x => 2 ** x), sqrt: value => unary(value, Math.sqrt),
    dot: (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0),
    min: (a, b) => vector(a, b, Math.min),
    clamp: (value, low, high) => vector(vector(value, low, Math.max), high, Math.min),
  };
  for (const size of [2, 3, 4]) functions[`vec${size}`] = (...args) =>
    args.length === 1 && !Array.isArray(args[0]) ? Array(size).fill(args[0]) : args.flat();
  const operations = {'+': (a, b) => vector(a, b, (x, y) => x + y),
    '-': (a, b) => vector(a, b, (x, y) => x - y), '*': (a, b) => vector(a, b, (x, y) => x * y),
    '/': (a, b) => vector(a, b, (x, y) => x / y), '>=': (a, b) => a >= b,
    '<=': (a, b) => a <= b, '!=': (a, b) => a !== b};
  const precedence = {'!=': 1, '>=': 2, '<=': 2, '+': 3, '-': 3, '*': 4, '/': 4};
  const evaluate = source => {
    const tokens = source.match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[A-Za-z_]\w*|>=|<=|!=|[^\s]/gi);
    let at = 0;
    const consume = expected => {assert.equal(tokens[at++], expected);};
    const expression = (minimum = 0) => {
      let value, token = tokens[at++];
      if (token === '-') value = unary(expression(5), x => -x);
      else if (token === '(') {value = expression(); consume(')');}
      else if (/^(?:\d|\.)/.test(token)) value = Number(token);
      else if (tokens[at] === '(') {
        at++; const args = [];
        if (tokens[at] !== ')') do {args.push(expression());} while (tokens[at] === ',' && ++at);
        consume(')'); assert.ok(functions[token], token); value = functions[token](...args);
      } else {assert.ok(Object.hasOwn(values, token), token); value = values[token];}
      while (tokens[at] === '.') {at++; value = swizzle(value, tokens[at++]);}
      while ((precedence[tokens[at]] ?? -1) >= minimum) {
        const operation = tokens[at++];
        value = operations[operation](value, expression(precedence[operation] + 1));
      }
      if (minimum === 0 && tokens[at] === '?') {
        at++; const yes = expression(); consume(':'); const no = expression(); value = value ? yes : no;
      }
      return value;
    };
    const result = expression(); assert.equal(at, tokens.length); return result;
  };
  for (const statement of NATIVE_SUMMON_RING_FRAGMENT.split(';').map(text => text.trim()).filter(Boolean)) {
    const assignment = statement.match(/^(?:(?:vec[234]|float|bool)\s+)?(\w+)(?:\.([rgba]+))?\s*=\s*([\s\S]+)$/);
    assert.ok(assignment, statement);
    const [, name, fields, source] = assignment, result = evaluate(source);
    if (fields) Array.from(fields).forEach((field, i) =>
      values[name]['rgba'.indexOf(field)] = Array.isArray(result) ? result[i] : result);
    else values[name] = result;
  }
  return values.diffuseColor;
}

test('the original ring, XYZ filled dot and Pendulum black backing keep distinct pixels', () => {
  const ring = original('Advance_s1', 'RING'), dot = original('Xyz_s1', 'ring_dot_small'),
    backing = original('Pendulum_s1', 'BK');
  assert.ok([ring, dot, backing].every(nativeSummonRingSupported));
  assert.equal(dot.native_shader_blob_sha256,
    NATIVE_SUMMON_RING_SOURCE.programs[1].compressedSha256);
  close(fragmentPixel(ring, [.5, .5]), [0, 0, 0, 0]);
  close(fragmentPixel(ring, [.85, .5]), [.28117915150836476, .36697769452367474, .5504665417855121, .06045557331916458]);
  close(fragmentPixel(dot, [.5, .5]), [1.2271134217981936, 1.7393160148563562, 1.6514585919524722, .4]);
  close(fragmentPixel(backing, [.5, .5]), [0, 0, 0, .4]);
  close(fragmentPixel(dot, [.95, .5]), [0, 0, 0, 0]);
});

test('original emission truth conversion and raw emission use separate shader branches', () => {
  const ring = original('Advance_s1', 'RING');
  ring.native_properties.floats._Emission_truth_on = 0;
  close(fragmentPixel(ring, [.85, .5]), [.3822587186355, .42192688924575, .6328903338686249, .06045557331916458]);
  const backing = original('Pendulum_s1', 'BK');
  backing.native_properties.colors._Emission_truth = [.001, .002, .003, 1];
  close(fragmentPixel(backing, [.5, .5]), [.00646160505, .0258464202, .05815444545, .4]);
});

test('unknown shaders, missing original parameters, depth fading and vertex offsets stay unsupported', () => {
  const ring = original('Advance_s1', 'RING');
  for (const change of [layer => {layer.native_shader = 'OtherShader';},
    layer => {layer.native_shader_blob_sha256 = 'different-publisher-program';},
    layer => {layer.shader = 'unsupported';}, layer => {delete layer.native_properties.colors._Emission_truth;},
    layer => {layer.native_properties.floats._Alpha = NaN;},
    layer => {layer.native_properties.floats._Soft_Particle = 1;},
    layer => {layer.native_properties.floats._Camera_Offset = .1;}]) {
    const layer = structuredClone(ring); change(layer);
    assert.equal(nativeSummonRingSupported(layer), false);
    assert.equal(configureNativeSummonMaterial(new THREE.MeshBasicMaterial(), layer), false);
  }
});

test('shader injection uses original uniforms and particle color without an extra mask or color conversion', () => {
  const layer = original('Ritual_s1', 'RING'), material = new THREE.MeshBasicMaterial({transparent: true}),
    shader = {uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader,
      fragmentShader: THREE.ShaderLib.basic.fragmentShader};
  material.color.setRGB(.25, .5, .75); material.opacity = .4;
  assert.equal(configureNativeSummonMaterial(material, layer), true);
  material.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('nativeSummonRingUv = uv;'));
  assert.ok(shader.fragmentShader.includes(NATIVE_SUMMON_RING_FRAGMENT));
  assert.doesNotMatch(shader.fragmentShader, /#include <(?:map|tonemapping|colorspace|fog)_fragment>/);
  assert.doesNotMatch(shader.fragmentShader, /smoothstep\(0\.64|max\(max\(/);
  assert.equal(shader.uniforms._Alpha.value, layer.native_properties.floats._Alpha);
  assert.deepEqual(shader.uniforms._Emission_truth.value, layer.native_properties.colors._Emission_truth);
  close(material.color.toArray(), [.25, .5, .75]); assert.equal(material.opacity, .4);
  assert.equal(material.toneMapped, false);
  assert.ok(material.customProgramCacheKey().includes(NATIVE_SUMMON_RING_SOURCE.fragmentSha256));
  assert.ok(NATIVE_SUMMON_RING_SOURCE.programs.some(program =>
    layer.native_shader_blob_sha256 === program.compressedSha256));
  material.dispose();
});
