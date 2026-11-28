/** A suspended astrolabe in an open cloud sea. Native cards keep their authored
 * anchors; these transparent ornaments have no floor and cannot receive hits.
 * The scene's existing resource owner disposes every geometry and material.
 */
export const LIGHT_DUEL_COURT = Object.freeze({
  id: 'light-court', name: '星辉决斗庭', background: '/assets/light-duel-cloudsea-v3.webp',
  bounds: Object.freeze({width: 82, depth: 65, surface: -.008}),
});

export function createLightDuelCourt(THREE, own = value => value) {
  const root = new THREE.Group();
  root.name = 'light-duel-court'; root.visible = false;
  const crystals = [], trails = [], glows = [];
  const noHit = () => {};
  const decorate = (object, name, parent = root) => {
    object.name = name;
    object.userData = {kind: 'light-court-decoration', nonInteractive: true};
    object.raycast = noHit;
    parent.add(object); return object;
  };
  root.userData = {kind: 'light-court-decoration', nonInteractive: true};
  const material = options => own(new THREE.MeshBasicMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, ...options,
  }));
  const mesh = (geometry, surface, name, parent = root) =>
    decorate(new THREE.Mesh(geometry, surface), name, parent);
  const line = (points, color, opacity, name, parent = root) => {
    const geometry = own(new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(...p))));
    const surface = own(new THREE.LineBasicMaterial({color, transparent: true, opacity, depthWrite: false}));
    return decorate(new THREE.LineSegments(geometry, surface), name, parent);
  };

  // Several irregular, soft cloud wisps replace a continuous surface. Their
  // alpha reaches zero before the circular geometry's edge; no panel outline,
  // opaque disc, contact shadow or rectangular foundation remains.
  const mistGeometry = own(new THREE.CircleGeometry(1, 64));
  const mist = (color, opacity) => own(new THREE.ShaderMaterial({
    uniforms: {mistColor: {value: new THREE.Color(color)}, mistAlpha: {value: opacity}},
    vertexShader: 'varying vec2 cloudUV; void main(){cloudUV=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader: `uniform vec3 mistColor; uniform float mistAlpha; varying vec2 cloudUV;
      void main(){
        vec2 p=cloudUV*2.0-1.0;
        vec2 warp=p+vec2(sin(p.y*5.0)*.08,sin(p.x*4.0)*.09);
        float edge=1.0-smoothstep(.20,.98,length(warp));
        float cloud=.52+.22*sin(p.x*3.4+sin(p.y*2.1))*sin(p.y*3.0-p.x*.6);
        float alpha=mistAlpha*edge*cloud;
        if(alpha<.0008) discard;
        gl_FragColor=vec4(mistColor,alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  }));
  const wisps = [
    [-29, -2.8, -21, 25, 14, .17, 0xd5e3e8, .065],
    [28, -3.4, 24, 24, 13, -.24, 0xefe2ce, .055],
    [-28, -5.0, 24, 29, 16, -.12, 0xe8e1d5, .05],
    [30, -5.7, -22, 26, 15, .29, 0xc7dce3, .06],
    [0, -7.5, -30, 30, 10, .06, 0xf3eadb, .035],
    [0, -8.2, 31, 28, 11, -.10, 0xdce6e9, .04],
  ];
  for (const [x, y, z, width, depth, turn, color, opacity] of wisps) {
    const cloud = mesh(mistGeometry, mist(color, opacity), 'star-court-cloud-wisp');
    cloud.position.set(x, y, z);
    cloud.rotation.set(-Math.PI / 2, 0, turn);
    cloud.scale.set(width, depth, 1);
    cloud.userData.mistAlpha = opacity;
  }

  // Two slender, tilted star paths surround the space, rather than outlining
  // a platform. The empty middle stays open to the generated cloud sea.
  const orbitGeometry = own(new THREE.TorusGeometry(1, .00115, 5, 160));
  for (const [index, width, depth, height, tilt, turn, color, opacity] of [
    [0, 45, 35, 1.9, .055, .09, 0xd9c397, .36],
    [1, 49, 38, 3.8, -.07, -.13, 0xc8d9df, .27],
  ]) {
    const orbit = mesh(orbitGeometry, material({color, opacity}), 'star-court-floating-star-trail');
    orbit.scale.set(width, depth, 45);
    orbit.rotation.set(-Math.PI / 2 + tilt, 0, turn);
    orbit.position.y = height;
    trails.push({object: orbit, turn, direction: index ? -1 : 1});
    glows.push({surface: orbit.material, opacity, phase: index * 1.6});
  }

  // The central sigil is drawn with fine, separated lines. It fits inside the
  // native extra-zone gap and has no filled circle under the playable cards.
  const sigil = decorate(new THREE.Group(), 'star-court-central-sigil');
  sigil.position.y = -.12;
  const circleSegments = (radius, start, end, count = 64) => {
    const points = [];
    for (let index = 0; index < count; index++) {
      for (const a of [start + (end - start) * index / count, start + (end - start) * (index + 1) / count])
        points.push([Math.sin(a) * radius, 0, Math.cos(a) * radius]);
    }
    return points;
  };
  line(circleSegments(4.85, 0, Math.PI * 2), 0xf2d29d, .34, 'star-court-sigil-outer-thread', sigil);
  const arcs = [], rays = [], star = [];
  for (let index = 0; index < 8; index++) {
    const angle = index * Math.PI / 4;
    arcs.push(...circleSegments(4.40, angle + .08, angle + .51, 8));
    rays.push([Math.sin(angle) * 3.8, 0, Math.cos(angle) * 3.8],
      [Math.sin(angle) * 4.05, 0, Math.cos(angle) * 4.05]);
    const a = angle, b = angle + Math.PI / 8, c = angle + Math.PI / 4;
    star.push([Math.sin(a) * 2.15, 0, Math.cos(a) * 2.15],
      [Math.sin(b) * .82, 0, Math.cos(b) * .82],
      [Math.sin(b) * .82, 0, Math.cos(b) * .82],
      [Math.sin(c) * 2.15, 0, Math.cos(c) * 2.15]);
  }
  line(arcs, 0xd9c397, .26, 'star-court-sigil-separated-arcs', sigil);
  line(rays, 0xf5d9a5, .34, 'star-court-sigil-ray-marks', sigil);
  line(star, 0xc8d9df, .30, 'star-court-sigil-star-thread', sigil);

  // Faceted crystals float entirely outside the native piles and fixtures.
  // Their small shards and suspended aureoles provide depth without plinths.
  const crystalGeometry = own(new THREE.OctahedronGeometry(1, 0));
  const crystalSurface = color => own(new THREE.ShaderMaterial({
    uniforms: {crystalColor: {value: new THREE.Color(color)}, crystalAlpha: {value: .82}},
    vertexShader: 'varying vec3 crystalNormal; void main(){crystalNormal=normalize(mat3(modelMatrix)*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader: `uniform vec3 crystalColor; uniform float crystalAlpha; varying vec3 crystalNormal;
      void main(){
        float facet=.64+max(0.0,dot(normalize(crystalNormal),normalize(vec3(-.55,.82,.28))))*.36;
        gl_FragColor=vec4(crystalColor*facet,crystalAlpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false,
  }));
  const crystalSurfaces = [crystalSurface(0xc6dce2), crystalSurface(0xefdfc1)];
  const shardSurface = material({color: 0xd7e6e8, opacity: .48});
  const auraSurface = material({color: 0xf8dfb1, opacity: .26});
  const auraGeometry = own(new THREE.TorusGeometry(1.7, .025, 5, 64));
  for (const [index, x, z, height, scale] of [
    [0, -44, -24, 4.2, 1.15], [1, 44, -24, 4.7, 1.05],
    [2, -44, 24, 4.5, 1.05], [3, 44, 24, 4.1, 1.15],
    [4, -49, 1, 6.1, .72], [5, 49, -1, 5.7, .72],
  ]) {
    const floating = decorate(new THREE.Group(), 'star-court-floating-crystal');
    floating.position.set(x, height, z);
    floating.scale.setScalar(scale);
    const crystal = mesh(crystalGeometry, crystalSurfaces[index % 2], 'star-court-crystal-prism', floating);
    crystal.scale.set(1, 1.85, 1);
    const aureole = mesh(auraGeometry, auraSurface, 'star-court-suspended-aureole', floating);
    aureole.rotation.set(-Math.PI / 2 + .20, 0, index * .25);
    aureole.position.y = -.35;
    for (let shard = 0; shard < 3; shard++) {
      const a = shard * Math.PI * 2 / 3 + index * .4;
      const piece = mesh(crystalGeometry, shardSurface, 'star-court-crystal-shard', floating);
      piece.scale.set(.17, .33, .17);
      piece.position.set(Math.sin(a) * 1.8, -.75 + shard * .4, Math.cos(a) * 1.8);
      piece.rotation.z = .18;
    }
    crystals.push({group: floating, height, phase: index * 1.4});
  }

  let animations = true;
  const reset = () => {
    for (const {group, height} of crystals) {group.position.y = height; group.rotation.y = 0;}
    for (const {object, turn} of trails) object.rotation.z = turn;
    for (const {surface, opacity} of glows) surface.opacity = opacity;
  };
  return {
    root,
    setActive(active, options = {}) {
      root.visible = Boolean(active); animations = options.animations !== false;
      if (!animations) reset();
    },
    tick(seconds) {
      if (!root.visible || !animations || !Number.isFinite(seconds)) return;
      for (const {group, height, phase} of crystals) {
        group.position.y = height + Math.sin(seconds * .45 + phase) * .14;
        group.rotation.y = seconds * .055;
      }
      for (const {object, turn, direction} of trails) object.rotation.z = turn + seconds * .006 * direction;
      for (const {surface, opacity, phase} of glows) surface.opacity = opacity + Math.sin(seconds * .35 + phase) * .014;
    },
  };
}
