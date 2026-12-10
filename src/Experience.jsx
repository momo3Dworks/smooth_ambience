import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { createWorld } from './world.js'
import { quality, dprFor, fixedDpr, phased, tierOf, outDpr } from './quality.js'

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

  // Resolución dinámica: el coste de esta escena es casi todo por píxel, así que el ritmo se sostiene moviendo la
  // resolución INTERNA de render (el canvas va siempre a resolución de salida y un pase FSR reescala la diferencia). Se vigila todo el tiempo y se aprende POR PLANO, porque cada plano cuesta distinto (los
  // primeros planos de los cristales, hasta un 30 % más):
  //  - al entrar en un plano se aplica su resolución ya aprendida; si aún no se conoce, se estima a partir de la del
  //    plano anterior y del coste relativo medido de cada uno. El cambio cae justo en el corte: no se ve.
  //  - si aun así baja de 60 fps, la resolución cae en el segundo siguiente y el nivel que falló queda como techo
  //    de ese plano. Cambiar de resolución realoja todos los buffers (un frame largo), así que sólo se sube en los
  //    cortes: un plano que la vez anterior aguantó sin bajar entra un 4 % más alto. En cámara libre no hay cortes
  //    y se sube poco a poco sobre la marcha.
  //  - lo aprendido se guarda en localStorage (en megapíxeles): la siguiente visita arranca sin tanteo.
  useEffect(() => {
    if (fixedDpr) return
    const TARGET = 50, area = () => window.innerWidth * window.innerHeight
    // coste relativo por píxel de cada plano (medido a resolución fija); 'free' = cámara libre, que puede acercarse
    const REL = { i0: 0.8, s0: 1, s1: 1.21, s2: 1.09, s3: 1.13, s4: 1.28, s5: 0.91, s6: 1.02, s7: 1.06, free: 1.25 }
    const rel = (k) => REL[k] ?? 1.1
    const KEY = 'acc.dpr.v3'
    let learned = {}
    try { learned = JSON.parse(localStorage.getItem(KEY)) || {} } catch { /* sin datos */ }
    const recall = (k) => learned[k] > 0.05 ? Math.sqrt((learned[k] * 1e6) / area()) : 0
    const remember = (k, v) => { learned[k] = +((v * v * area()) / 1e6).toFixed(3); try { localStorage.setItem(KEY, JSON.stringify(learned)) } catch { /* modo privado */ } }
    let tier = phased ? tierOf('medium') : quality
    let shot = 'i0', dpr = dprFor(tier.px), ceil = {}, probed = {}, noProbe = {}, warm = 0, stable = 0, raised = 0, headroom = 0, low = 0
    const cap = () => Math.min(dprFor(tier.pxMax), ceil[shot] ?? 9)
    const setInner = (v) => world.setRenderScale(v / outDpr())
    const apply = (v) => { warm = 0; stable = 0; if (Math.abs(v - dpr) < dpr * 0.015) return; dpr = v; setInner(dpr) }
    const enter = (k) => {
      const prev = shot
      shot = k; raised = 0
      const known = recall(k)
      // un plano conocido entra un 4 % más alto para tantear margen; si ese tanteo falla una vez, no se repite
      const want = known && !noProbe[k] ? known * 1.04 : known
      probed[k] = want > known
      apply(Math.min(cap(), want || dpr * Math.sqrt(rel(prev) / rel(k)) * (rel(k) > rel(prev) ? 0.97 : 1)))
    }
    setDpr(outDpr())
    setInner(dpr)
    enter(shot)
    const control = (fps) => {
      if (document.hidden) return
      if (warm++ < 1) return // el primer segundo tras un cambio incluye el realojo de buffers
      // por debajo del objetivo: dos segundos seguidos (uno suelto suele ser el tirón de un corte) o un bajón claro
      low = fps < TARGET - 3 ? low + 1 : 0
      if (low >= 2 || fps < TARGET - 8) {
        low = 0
        if (probed[shot]) noProbe[shot] = true
        if (raised) { ceil[shot] = dpr * 0.97; const back = raised; raised = 0; apply(back) } // la subida no cabía: se deshace
        else { ceil[shot] = dpr * 0.985; apply(Math.max(0.3, dpr * Math.min(0.96, Math.max(0.7, fps / (TARGET + 2))))) }
        return
      }
      if (fps > TARGET * 1.25 && dpr < cap()) { apply(Math.min(cap(), dpr * 1.1)); return } // pantalla rápida con margen de sobra
      stable++
      // el objetivo está por debajo del refresco de la pantalla: mientras el ritmo siga pegado al refresco hay margen,
      // y se cambia por resolución. Entre TARGET - 3 y TARGET + 8 no se toca nada (zona muerta: evita el vaivén)
      headroom = fps >= TARGET + 8 ? headroom + 1 : 0
      if (headroom >= 3 && dpr * 1.05 <= cap()) { headroom = 0; if (stable >= 3) remember(shot, dpr); const from = dpr; apply(dpr * 1.05); raised = from; return }
      if (stable === 4) raised = 0
      if (stable === 3) remember(shot, dpr)
      if (shot === 'free' && stable >= 8 && dpr * 1.04 <= cap()) { const from = dpr; apply(dpr * 1.04); raised = from }
      // tras un bajón pasajero (otra pestaña, el sistema) la resolución queda muy por debajo de la que falló: se recupera
      else if (ceil[shot] && stable >= 6 && dpr * 1.08 <= cap()) { const from = dpr; apply(dpr * 1.08); raised = from }
    }
    world.onFps = control
    world.onPhase = (next) => { tier = next }
    world.onShot = enter
    const onResize = () => { ceil = {}; noProbe = {}; setDpr(outDpr()); setInner(dpr); enter(shot) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [world, setDpr])

  // prioridad 1: R3F deja de renderizar por su cuenta y el RenderPipeline toma el control
  useFrame((_, delta) => { if (ready.current) world.frame(Math.min(delta, 1 / 20)) }, 1)

  return <primitive object={world.root} />
}
