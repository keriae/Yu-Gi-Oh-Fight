/** CameraManager.light references GlobalFieldLight in scenemain.bundle.
 * Directions already include the single Unity-to-Three Z reflection.
 * Mount beside the model root, so switching viewers cannot rotate the lights.
 */
export const NATIVE_DUEL_LIGHTS = Object.freeze([
  Object.freeze({name:'KeyLight',intensity:1,position:Object.freeze([-.0550014299,.9931135806,-.1034427010])}),
  Object.freeze({name:'FillLight',intensity:.699999988,position:Object.freeze([.6830125510,-.2588191072,.6830127751])}),
  Object.freeze({name:'BackLight',intensity:.5,position:Object.freeze([-.6830125510,-.2588191072,.6830127751])})
]);

export function mountNativeDuelLighting(parent,THREE) {
  const group=new THREE.Group();group.name='native-global-field-light';
  for(const source of NATIVE_DUEL_LIGHTS){
    const light=new THREE.DirectionalLight(0xffffff,source.intensity);
    light.name=source.name;light.position.set(...source.position);
    light.target.position.set(0,0,0);group.add(light,light.target);
  }
  parent.add(group);let disposed=false;
  return {group,dispose(){if(disposed)return;disposed=true;parent.remove(group);for(const child of group.children)child.dispose?.();group.clear();}};
}
