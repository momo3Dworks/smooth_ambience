import * as THREE from 'three/webgpu'
import { buildCaveGeometry, buildSpikesGeometry } from './layout.js'
import { makeRockMaterial } from '../materials/rock.js'

export function createCave() {
  const group = new THREE.Group()
  const cave = new THREE.Mesh(buildCaveGeometry(), makeRockMaterial())
  cave.castShadow = cave.receiveShadow = true
  cave.name = 'cave'
  // estalactitas y estalagmitas: siempre mojadas (por ellas escurre el agua que gotea)
  const spikes = new THREE.Mesh(buildSpikesGeometry(), makeRockMaterial({ wet: 0.75, wallFlow: false }))
  spikes.castShadow = spikes.receiveShadow = true
  spikes.name = 'spikes'
  group.add(cave, spikes)
  return { group }
}
