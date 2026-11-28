/** Small cloud instruments for the open star court. Their shapes and emblems
 * are decorative only; the native parent owns labels, colliders and actions.
 */
export function createLightDuelInstrument(THREE, kind = 0, own = value => value) {
  const instrumentKind = [0, 1, 2, 3].includes(Number(kind)) ? Number(kind) : 0;
  const root = new THREE.Group();
  root.name = `light-duel-instrument-${instrumentKind}`;
  const inert = () => {};
  const decorate = (object, name, parent = root) => {
    object.name = name;
    object.userData = {kind: 'light-instrument-decoration', instrumentKind, nonInteractive: true};
    object.raycast = inert;
    parent.add(object); return object;
  };
  root.userData = {kind: 'light-instrument-decoration', instrumentKind, nonInteractive: true};
  root.raycast = inert;
  const cloudy = [];
  const basic = (color, opacity) => own(new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
  }));
  const lineMaterial = (color, opacity) => own(new THREE.LineBasicMaterial({
    color, transparent: true, opacity, depthWrite: false,
  }));
  const lines = (points, surface, name, parent = root, loop = false) => {
    const geometry = own(new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(...p))));
    const object = loop ? new THREE.LineLoop(geometry, surface) : new THREE.LineSegments(geometry, surface);
    return decorate(object, name, parent);
  };

  // An asymmetrical scalloped contour, with a rounded three-dimensional crown
  // and fading edge. There is no extruded rim or white cylindrical disc.
  const outline = new THREE.Shape();
  outline.moveTo(-2.45, .90);
  outline.bezierCurveTo(-3.00, .40, -3.00, -.35, -2.43, -.85);
  outline.bezierCurveTo(-2.50, -1.25, -1.88, -1.80, -1.27, -1.35);
  outline.bezierCurveTo(-1.10, -2.16, .20, -2.12, .58, -1.43);
  outline.bezierCurveTo(1.31, -1.89, 2.18, -1.35, 2.12, -.63);
  outline.bezierCurveTo(2.84, -.61, 2.95, .36, 2.35, .77);
  outline.bezierCurveTo(2.63, 1.38, 1.81, 1.75, 1.23, 1.28);
  outline.bezierCurveTo(.77, 2.10, -.59, 2.13, -1.10, 1.33);
  outline.bezierCurveTo(-1.62, 1.83, -2.45, 1.52, -2.45, .90);
  outline.closePath();
  const contour = outline.getSpacedPoints(192).slice(0, -1);
  const positions = [0, .265, 0], radii = [0], uv = [.5, .5], indices = [];
  const count = contour.length, rings = 7;
  const indexAt = (ring, point) => 1 + (ring - 1) * count + point % count;
  for (let ring = 1; ring <= rings; ring++) {
    const r = ring / rings;
    for (let point = 0; point < count; point++) {
      const p = contour[point], angle = Math.atan2(p.y, p.x);
      const x = p.x * r, z = p.y * r;
      positions.push(x, .105 + .16 * (1 - r * r) + Math.sin(angle * 3) * .018 * (1 - r), z);
      radii.push(r); uv.push(x / 6 + .5, z / 4.6 + .5);
      if (ring === 1) indices.push(0, indexAt(ring, point + 1), indexAt(ring, point));
      else {
        const a = indexAt(ring - 1, point), b = indexAt(ring - 1, point + 1);
        const c = indexAt(ring, point), d = indexAt(ring, point + 1);
        indices.push(a, b, d, a, d, c);
      }
    }
  }
  const geometry = own(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('cloudRadius', new THREE.Float32BufferAttribute(radii, 1));
  geometry.setIndex(indices); geometry.computeVertexNormals();
  const cloudMaterial = (color, opacity) => {
    const surface = own(new THREE.ShaderMaterial({
      uniforms: {cloudColor: {value: new THREE.Color(color)}, cloudAlpha: {value: opacity},
        feedback: {value: 0}, available: {value: 0}},
      vertexShader: `attribute float cloudRadius; varying float cloudEdge; varying vec3 cloudNormal; varying vec2 cloudUV;
        void main(){cloudEdge=cloudRadius;cloudUV=uv;cloudNormal=normalize(mat3(modelMatrix)*normal);
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader: `uniform vec3 cloudColor; uniform float cloudAlpha; uniform float feedback; uniform float available;
        varying float cloudEdge; varying vec3 cloudNormal; varying vec2 cloudUV;
        void main(){
          float softness=1.0-smoothstep(.80,1.0,cloudEdge);
          float shade=.94+.06*abs(normalize(cloudNormal).y);
          float silk=sin(cloudUV.x*19.0+cloudUV.y*6.0)*sin(cloudUV.y*13.0)*.006;
          vec3 pearl=mix(cloudColor,vec3(1.0,.985,.94),feedback*.16);
          float alpha=min(.91,cloudAlpha+feedback*.06+available*.015)*softness;
          if(alpha<.001)discard;
          gl_FragColor=vec4(pearl*(shade+silk),alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    cloudy.push(surface); return surface;
  };
  const glow = decorate(new THREE.Mesh(geometry, cloudMaterial(0xebdfff, .075)), 'light-instrument-cloud-glow');
  glow.scale.set(1.035, .6, 1.035); glow.position.y = -.14;
  const lower = decorate(new THREE.Mesh(geometry, cloudMaterial(0xe2e7f7, .22)), 'light-instrument-cloud-veil');
  lower.scale.set(.98, .7, .98); lower.position.y = -.07;
  const body = decorate(new THREE.Mesh(geometry, cloudMaterial(0xfff5e1, .79)), 'light-instrument-cloud-body');
  const rimSurface = lineMaterial(0xc2a576, .65);
  const liningSurface = lineMaterial(0xe2cb9e, .29);
  lines(contour.map(p => [p.x, .12, p.y]), rimSurface, 'light-instrument-cloud-rim', root, true);
  lines(contour.map(p => [p.x * .915, .155, p.y * .915]), liningSurface, 'light-instrument-cloud-lining', root, true);

  // A tiny side badge sits beyond the widest native inscription (2.9 * 1.45).
  // The entire center remains plain pearl so MAIN/turn/count glyphs stay clear.
  const badge = decorate(new THREE.Group(), ['light-instrument-turn-emblem', 'light-instrument-sun-emblem',
    'light-instrument-moon-emblem', 'light-instrument-star-gate-emblem'][instrumentKind]);
  badge.position.set(-2.44, .25, -.62);
  const emblemSurface = lineMaterial(0x7b5d33, .90);
  const badgeSurface = lineMaterial(0xd3b889, .45);
  const arc = (radius, start = 0, end = Math.PI * 2, steps = 32, aspect = 1) => {
    const points = [];
    for (let i = 0; i < steps; i++) for (const a of [start + (end - start) * i / steps, start + (end - start) * (i + 1) / steps])
      points.push([Math.cos(a) * radius, 0, Math.sin(a) * radius * aspect]);
    return points;
  };
  lines(arc(.315, -.26, Math.PI * 2 - .52, 40), badgeSurface, 'light-instrument-emblem-aureole', badge);
  const glyph = [];
  if (instrumentKind === 0) {
    glyph.push(...arc(.20));
    glyph.push([0, .018, -.14], [0, .018, 0], [0, .018, 0], [.11, .018, .07]);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      glyph.push([Math.cos(a) * .165, 0, Math.sin(a) * .165], [Math.cos(a) * .20, 0, Math.sin(a) * .20]);
    }
  } else if (instrumentKind === 1) {
    glyph.push(...arc(.115));
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      glyph.push([Math.cos(a) * .16, 0, Math.sin(a) * .16], [Math.cos(a) * .23, 0, Math.sin(a) * .23]);
    }
  } else if (instrumentKind === 2) {
    glyph.push(...arc(.22, Math.PI * .21, Math.PI * 1.79, 32));
    const inner = arc(.19, Math.PI * .26, Math.PI * 1.74, 30);
    glyph.push(...inner.map(([x,y,z]) => [x + .09, y + .015, z]));
    glyph.push([.12, 0, -.075], [.12, 0, .075], [.045, 0, 0], [.195, 0, 0]);
  } else {
    glyph.push(...arc(.225, .13, Math.PI * 2 - .13, 40, .72));
    const corners = [[0, .09, -.16], [.10, .09, 0], [0, .09, .16], [-.10, .09, 0]];
    for (let i = 0; i < 4; i++) glyph.push(corners[i], corners[(i + 1) % 4]);
    glyph.push([-.20, 0, 0], [-.14, .045, 0], [.14, .045, 0], [.20, 0, 0]);
  }
  lines(glyph, emblemSurface, 'light-instrument-emblem-glyph', badge);
  const sparkleSurface = basic(0xe8cf9c, .44);
  const sparkleGeometry = own(new THREE.OctahedronGeometry(.034, 0));
  for (const [x,z] of [[-2.28, 1.13], [2.32, -.33]]) {
    const sparkle = decorate(new THREE.Mesh(sparkleGeometry, sparkleSurface), 'light-instrument-edge-star');
    sparkle.position.set(x, .21, z); sparkle.scale.y = .7;
  }

  const idleGold = new THREE.Color(0xc2a576), activeGold = new THREE.Color(0xf7d392);
  const setFeedback = (response = 0, hasActions = false) => {
    const number = Number(response), feedback = Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
    const available = hasActions ? 1 : 0;
    for (const surface of cloudy) {
      surface.uniforms.feedback.value = feedback;
      surface.uniforms.available.value = available;
    }
    rimSurface.opacity = .65 + available * .06 + feedback * .20;
    rimSurface.color.copy(idleGold).lerp(activeGold, feedback);
    liningSurface.opacity = .29 + available * .045 + feedback * .14;
    emblemSurface.opacity = .90 + feedback * .09;
    badgeSurface.opacity = .45 + available * .05 + feedback * .20;
    sparkleSurface.opacity = .44 + available * .07 + feedback * .12;
  };
  setFeedback();
  return {root, inscriptionHeight: .40, textColor: '#6b5435', setFeedback};
}
