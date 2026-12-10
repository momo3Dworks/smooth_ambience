import * as THREE from 'three/webgpu'
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js'
import { LightProbeGridHelper } from 'three/addons/helpers/LightProbeGridHelper.js'
import { IrradianceProbeColumn, IrradianceProbeColumnHelper } from 'three-advanced-techniques/rendering/environment-lighting/IrradianceProbeColumn.js'
import { SlicedPMREMGenerator } from 'three-advanced-techniques/rendering/environment-lighting/SlicedPMREMGenerator.js'
import { CLUSTER_FOCUS } from '../scene/layout.js'

// Iluminación global en tres capas, todas en GPU:
//  1. LightProbeGrid (mrdoob): rejilla 3D de sondas SH L2 horneada al cargar, con rebotes. Difusa indirecta que
//     cambia con la posición (es la versión WebGPU de webgl_lightprobes).
//  2. SlicedPMREMGenerator (three-advanced-techniques): el PMREM de la propia cueva, regenerado unas caras por
//     frame. Es el especular de la roca mojada y los charcos y lo que refractan los cristales.
//  3. IrradianceProbeColumn: sondas SH apiladas en el eje del cluster, vivas (siguen el parpadeo del fuego).
// El SSGI del post-proceso añade encima el rebote de corto alcance y la oclusión.
const nextFrame = () => new Promise((r) => requestAnimationFrame(r))

export function createGI({ renderer, scene }) {
  const grid = new LightProbeGrid(20, 8, 18, 10, 5, 9)
  grid.position.set(0, 3.4, 0)
  grid.intensity = 0.7
  const total = grid.resolution.x * grid.resolution.y * grid.resolution.z
  const bakeOpts = { cubemapSize: 16, near: 0.05, far: 45 }

  // horneado repartido en frames: paso 0 = luz directa, pasos siguientes = rebotes
  async function bakeGrid(bounces, onProgress) {
    scene.add(grid)
    const chunk = 30
    for (let pass = 0; pass <= bounces; pass++) {
      for (let start = 0; start < total; start += chunk) {
        grid.bake(renderer, scene, { ...bakeOpts, start, count: Math.min(chunk, total - start), pass, bounces: 0 })
        onProgress?.((pass * total + start) / ((bounces + 1) * total))
        await nextFrame()
      }
    }
  }

  const generator = new SlicedPMREMGenerator(renderer)
  const capture = { near: 0.05, far: 45, size: 256, position: CLUSTER_FOCUS.clone() }
  let pmrem = null, job = null
  const column = new IrradianceProbeColumn([0.2, 0.95, 1.9], { near: 0.05, far: 45, size: 32, windowing: 0.6 })
  column.position.set(0, 0, 0)

  async function initEnvironment() {
    await generator.compileAsync(scene, capture)
    pmrem = generator.fromScene(scene, 0, capture.near, capture.far, capture)
    await column.compileAsync(renderer, scene)
    column.update(renderer, scene)
    return pmrem
  }

  // un trozo por frame: caras/mips del PMREM y después las sondas de la columna de dos en dos caras
  let colStep = -1
  function update() {
    if (!pmrem) return
    if (colStep < 0) {
      job ??= generator.fromSceneSliced(scene, { ...capture, facesPerSlice: 1, lodsPerSlice: 3 })
      if (job.step()) { job.copyTo(pmrem); job = null; colStep = 0 }
    } else {
      const probe = Math.floor(colStep / 3), f = (colStep % 3) * 2
      column.capture(renderer, scene, probe, { faces: [f, f + 2] })
      if (++colStep >= column.count * 3) { column.project(renderer); colStep = -1 }
    }
  }

  let helpers = null
  function toggleHelpers() {
    if (!helpers) {
      helpers = new THREE.Group()
      helpers.add(new LightProbeGridHelper(grid, 0.12), new IrradianceProbeColumnHelper(column, { radius: 0.09 }))
      scene.add(helpers)
    } else helpers.visible = !helpers.visible
  }

  return { grid, column, bakeGrid, initEnvironment, update, toggleHelpers, get pmrem() { return pmrem } }
}
