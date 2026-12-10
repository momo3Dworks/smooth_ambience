import * as THREE from 'three/webgpu'
import { buildCrystalGeometry } from './crystalData.js'
import { makeCrystalMaterial } from '../materials/crystal.js'
import { makeRockMaterial } from '../materials/rock.js'
import { vnoise3 } from '../lib/noiseCpu.js'

// montículo de roca del que brotan los cristales
export function createMound() {
  const g = new THREE.SphereGeometry(1, 64, 24, 0, Math.PI * 2, 0, Math.PI / 2)
  const p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const n = 1 + 0.16 * vnoise3(x * 2.3, y * 2.3, z * 2.3) + 0.06 * vnoise3(x * 7, y * 7, z * 7)
    p.setXYZ(i, x * 1.15 * n, y * 0.34 * n - 0.02, z * 1.15 * n)
  }
  g.deleteAttribute('uv')
  g.computeVertexNormals()
  const mesh = new THREE.Mesh(g, makeRockMaterial({ wet: 0.25, wallFlow: false }))
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

export function createCrystals({ envTexture, column }) {
  const mesh = new THREE.Mesh(buildCrystalGeometry(), makeCrystalMaterial({ envTexture, column }))
  mesh.castShadow = true
  mesh.name = 'crystals'
  return mesh
}
