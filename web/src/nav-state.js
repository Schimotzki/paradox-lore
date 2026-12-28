// Pure soft-navigation route classification and bounded view-state store
export const EU5_MAP_LOC_RE = /^\/[a-z]{2}\/eu5\/map\/(?:location\/)?([^/]+)$/

export function classifyNavigation({ currentPath, targetPath, hasLiveMap = false }) {
  if (targetPath === currentPath) return 'same-path'
  if (hasLiveMap && EU5_MAP_LOC_RE.test(targetPath)) return 'map-loc'
  return 'swap'
}

export function createViewStateStore(max = 64) {
  const map = new Map()
  return {
    get(key) {
      if (key == null || !map.has(key)) return null
      const val = map.get(key)
      map.delete(key)
      map.set(key, val)
      return val
    },
    set(key, val) {
      if (key == null) return
      if (map.has(key)) map.delete(key)
      map.set(key, val)
      if (map.size > max) map.delete(map.keys().next().value)
    },
    size() {
      return map.size
    },
  }
}
