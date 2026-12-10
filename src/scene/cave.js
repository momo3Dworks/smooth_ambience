import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { buildCaveGeometry, buildSpikesGeometry } from './layout.js'
import { makeRockMaterial } from '../materials/rock.js'
import { buildCorridorGeometry, setCorridorAttributes } from './corridor.js'
import { flag } from '../quality.js'
import modelUrl from '../models/cave_corridor.glb?url'

// La cueva y el corredor vienen de un modelo retocado a mano en Blender (src/models/cave_corridor.glb): la unión
// entre ambos está modelada, no recortada por shader. Se exportó desde la geometría generada por código
// (tools/export-glb.mjs), así que las posiciones coinciden con todo lo demás (cristales, charcos, cámaras).
// El archivo va comprimido con Draco (tools/compress-glb.py, 6,6 MB → 0,45 MB); el decodificador wasm está en public/draco.
// ?procedural vuelve a la geometría generada, con el recorte por fragmento; también es el respaldo si el modelo
// no carga. Estalactitas y estalagmitas son siempre generadas: de sus puntas salen las gotas.
export function createCave() {
  const group = new THREE.Group()
  const custom = !flag('procedural')
  const mk = (name, mat) => {
    const m = new THREE.Mesh(new THREE.BufferGeometry(), mat)
    m.castShadow = m.receiveShadow = true
    m.name = name
    return m
  }
  const cave = mk('cave', makeRockMaterial({ cut: custom ? null : 0.92, doubleSide: true }))
  const corridor = mk('corridor', makeRockMaterial({ corridor: true, cut: custom ? null : -0.25, doubleSide: true }))
  // estalactitas y estalagmitas: siempre mojadas (por ellas escurre el agua que gotea)
  const spikes = mk('spikes', makeRockMaterial({ wet: 0.75, wallFlow: false }))
  spikes.geometry = buildSpikesGeometry()
  group.add(cave, spikes, corridor)

  const procedural = () => { cave.geometry = buildCaveGeometry(); corridor.geometry = buildCorridorGeometry() }
  const clean = (g) => { // sólo posición y normal; lo demás (uv, colores) no se usa
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k)
    g.computeBoundingSphere()
    return g
  }
  const ready = !custom ? Promise.resolve(procedural()) : (() => {
    const draco = new DRACOLoader().setDecoderPath(import.meta.env.BASE_URL + 'draco/')
    return new GLTFLoader().setDRACOLoader(draco).loadAsync(modelUrl).finally(() => draco.dispose())
  })().then((gltf) => {
    const get = (n) => gltf.scene.getObjectByName(n)?.geometry
    const c = get('cave'), t = get('corridor')
    if (!c) throw new Error('el modelo no tiene un objeto "cave"')
    cave.geometry = clean(c)
    if (t) corridor.geometry = setCorridorAttributes(clean(t))
    else corridor.visible = false // corredor fundido con la cueva en un solo objeto
  }).catch((e) => { console.warn('Modelo de la cueva no disponible, se usa la geometría generada:', e.message); cave.material = makeRockMaterial({ cut: 0.92, doubleSide: true }); corridor.material = makeRockMaterial({ corridor: true, cut: -0.25, doubleSide: true }); procedural() })
  return { group, ready }
}
