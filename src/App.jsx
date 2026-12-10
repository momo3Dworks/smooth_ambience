import * as THREE from 'three/webgpu'
import { Canvas } from '@react-three/fiber'
import { Experience } from './Experience.jsx'
import { Overlay } from './ui/Overlay.jsx'
import { quality, dprFor, fixedDpr } from './quality.js'

async function createRenderer(props) {
  const renderer = new THREE.WebGPURenderer({ canvas: props.canvas, antialias: false, powerPreference: 'high-performance' })
  await renderer.init()
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.8
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  return renderer
}

export function App() {
  return (
    <>
      <Canvas shadows gl={createRenderer} dpr={fixedDpr ?? dprFor(quality.px)} camera={{ fov: 36, near: 0.1, far: 60, position: [5.5, 1.5, 5.5] }}>
        <Experience />
      </Canvas>
      <Overlay />
    </>
  )
}
