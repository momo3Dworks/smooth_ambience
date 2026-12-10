// Estado mínimo compartido entre el overlay (React DOM) y el mundo 3D (imperativo).
const subs = new Set()
export const ui = {
  state: { freeCam: false, sound: false },
  set(patch) { ui.state = { ...ui.state, ...patch }; subs.forEach((f) => f()) },
  subscribe(f) { subs.add(f); return () => subs.delete(f) },
  get: () => ui.state,
}
