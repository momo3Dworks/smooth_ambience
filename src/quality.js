// Niveles de calidad (?q=low|medium|high|ultra). px / pxMax = megapíxeles renderizados (inicial / tope): la
// resolución de render se calibra sola al arrancar (ver Experience.jsx). ?dpr=0.8 la fija a mano.
const TIERS = {
  low: { px: 0.45, pxMax: 0.9, shadow: 512, fire: { render: 0.7, phys: 0.7, steps: 12 }, ssgi: false, bounces: 3, causticRes: 64, ripple: 192, fogSteps: 6, beamSteps: 6, motes: 120, dofScale: 0.5 },
  medium: { px: 0.8, pxMax: 1.6, shadow: 1024, fire: { render: 1, phys: 1, steps: 16 }, ssgi: true, ssgiSlices: 1, ssgiSteps: 8, bounces: 4, causticRes: 96, ripple: 256, fogSteps: 10, beamSteps: 8, motes: 220, dofScale: 0.2 },
  high: { px: 1.3, pxMax: 2.4, shadow: 1024, fire: { render: 1.25, phys: 1.2, steps: 20 }, ssgi: true, ssgiSlices: 2, ssgiSteps: 8, bounces: 5, causticRes: 128, ripple: 256, fogSteps: 12, beamSteps: 10, motes: 320, dofScale: 0.2 },
  ultra: { px: 2.2, pxMax: 4.2, shadow: 2048, fire: { render: 1.5, phys: 1.4, steps: 24 }, ssgi: true, ssgiSlices: 2, ssgiSteps: 12, bounces: 6, causticRes: 160, ripple: 384, fogSteps: 16, beamSteps: 14, motes: 480, dofScale: 0.2 },
}
export const params = new URLSearchParams(location.search)
export const qualityName = TIERS[params.get('q')] ? params.get('q') : 'ultra'
export const quality = TIERS[qualityName]
// Sin ?q explícito la calidad va por fases: medium mientras se camina por el corredor, high dentro de la cueva.
// Lo que cambia en caliente es el presupuesto de resolución y los cortes del SSGI; lo demás (rebotes de los
// cristales, sombras, fuego) se compila una vez con el nivel alto.
export const phased = !TIERS[params.get('q')]
export const tierOf = (name) => TIERS[name]
export const flag = (name) => params.has(name) && params.get(name) !== '0'

// escala de render (dpr de R3F) para un presupuesto de megapíxeles en la ventana actual
export const dprFor = (mp) => Math.min(window.devicePixelRatio, Math.sqrt((mp * 1e6) / (window.innerWidth * window.innerHeight)))
export const fixedDpr = params.has('dpr') ? +params.get('dpr') : null
// Resolución de SALIDA (la del canvas): nativa, con un tope de 4 MP. La escena se dibuja a una resolución interna
// menor y un pase FSR 1 la reescala hasta aquí (ver fx/pipeline.js).
export const outDpr = () => Math.min(window.devicePixelRatio, Math.sqrt(4e6 / (window.innerWidth * window.innerHeight)))
