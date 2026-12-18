import { useLoader, useThree, type RootState } from '@react-three/fiber'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import { Texture } from 'three'
import { useMemo } from 'react'

const loaders = new WeakMap<object, KTX2Loader>()
export function releaseBasisLoader(gl: RootState['gl']) {
  loaders.get(gl)?.dispose()
  loaders.delete(gl)
}
export function basisLoader(gl: RootState['gl']) {
  let loader = loaders.get(gl)
  if (!loader) {
    loader = new KTX2Loader().setWorkerLimit(2).setTranscoderPath('/basis/').detectSupport(gl)
    loaders.set(gl, loader)
  }
  return loader
}

export function useKTX2Texture(paths: Record<string, string>) {
  const gl = useThree((state) => state.gl)
  
  const { keys, urls } = useMemo(() => {
    const keys = Object.keys(paths)
    const urls = Object.values(paths).map(p => p.replace('.png', '.ktx2').replace('.jpg', '.ktx2'))
    return { keys, urls }
  }, [paths])

  const textures = useLoader(basisLoader(gl), urls)

  const result = useMemo(() => {
      const res: Record<string, Texture> = {}
      
      if (Array.isArray(textures)) {
          keys.forEach((key, i) => res[key] = textures[i])
      } else {
          res[keys[0]] = textures as Texture
      }
      
      return res
  }, [textures, keys])
  
  return result
}
