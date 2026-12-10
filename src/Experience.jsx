import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { createWorld } from './world.js'
import { quality, dprFor, fixedDpr } from './quality.js'

// R3F monta el canvas/renderer WebGPU y el bucle; el mundo se construye de forma imperativa (TSL, compute, bakes).
export function Experience() {
  const { gl, scene, camera, setDpr } = useThree()
  const world = useMemo(() => createWorld({ renderer: gl, scene, camera }), [gl, scene, camera])
  const ready = useRef(false)

  useEffect(() => {
    let dead = false
    world.init().then(() => { if (!dead) ready.current = true })
    return () => { dead = true; world.dispose() }
  }, [world])

  // Punto dulce automático: durante los primeros segundos se mide el ritmo real y se ajusta la resolución de render
  // (el coste de esta escena es casi todo por píxel). Después se bloquea para no provocar tirones.
  useEffect(() => {
    if (fixedDpr) return
    let dpr = dprFor(quality.px), steps = 0
    world.onFps = (fps) => {
      if (steps++ >= 7) { world.onFps = null; return }
      if (steps < 2) return // el primer segundo incluye compilación de shaders
      const max = dprFor(quality.pxMax)
      if (fps < 50) dpr = Math.max(0.45, dpr * Math.max(0.8, Math.sqrt(fps / 58)))
      else if (fps > 80 && dpr < max) dpr = Math.min(max, dpr * 1.1)
      else return
      setDpr(dpr)
    }
    const onResize = () => { dpr = dprFor(quality.px); steps = 0; setDpr(dpr) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [world, setDpr])

  // prioridad 1: R3F deja de renderizar por su cuenta y el RenderPipeline toma el control
  useFrame((_, delta) => { if (ready.current) world.frame(Math.min(delta, 1 / 20)) }, 1)

  return <primitive object={world.root} />
}
