import * as THREE from 'three'
import { useMemo, useEffect, memo, useState } from 'react'
import { useThree } from '@react-three/fiber'
import { texture, equirectUV, uniform, mx_rotate3d, vec3, positionWorld, float, mix, smoothstep } from 'three/tsl'
import { basisLoader } from '@core/hooks/useKTX2Texture'
import { qualityProfile } from '../../core/quality'
import { CameraMode, useGameStore } from '../../core/store/gameStore'
import { uTime, uStarIntensity, uSkyTop, uSkyHorizon, uVacuumNight, uSkyBlend } from '../../core/shaders/uniforms';

export const Background = memo(function Background({ intensity, axis, speed }: { intensity: number, axis: [number, number, number], speed: number }) {
  const { scene, gl } = useThree()

  const uniforms = useMemo(() => ({
    uIntensity: uniform(0.1),
    uSpeed: uniform(0.05),
    uAxis: uniform(vec3(0, 1, 0)),
  }), [])

  const cameraMode = useGameStore((state) => state.cameraMode);
  const [map, setMap] = useState<THREE.Texture | null>(null)
  useEffect(() => {
    const size = qualityProfile.tier === 'high' ? 4 : qualityProfile.tier === 'low' ? 1 : 2
    let active = true, loaded: THREE.Texture | null = null
    Promise.resolve().then(async () => {
      if (!active) return
      const t = await basisLoader(gl).loadAsync(`/textures/starmap_2020_${size}k.ktx2`)
      if (!active) { t.dispose(); return }
      t.mapping = THREE.EquirectangularReflectionMapping
      t.colorSpace = THREE.SRGBColorSpace
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      loaded = t
      setMap(t)
    }).catch(err=>console.warn('[sky] 星图不可用，保留渐变天空与星点',err))
    return () => { active=false; loaded?.dispose() }
  }, [gl])

  useEffect(() => {
    uniforms.uIntensity.value = cameraMode === CameraMode.FPV ? 1 : intensity
    uniforms.uAxis.value.set(axis[0], axis[1], axis[2]).normalize()
    uniforms.uSpeed.value = speed
  }, [cameraMode, intensity, axis, speed])

  useEffect(() => {
    {
      const dir = positionWorld.normalize()
      const angle = uTime.mul(uniforms.uSpeed)
      const rotatedDir = mx_rotate3d(dir, angle, uniforms.uAxis)
      const finalUVs = equirectUV(rotatedDir)


      // ★ 昼夜循环：`uStarIntensity` 由 `core/sky/sunCycle.ts` 每帧写（1=深夜，0=白天）。
      //   白天不能是「星空被调暗」——那是一片灰，得换成真正的天光渐变。
      //   `positionWorld` 在背景 pass 里就是视线方向（three 在背景渲染时按射线布置），
      //   所以它的 y 分量就是「抬头多高」，用来做天顶↔地平线的渐变。
      const viewDir = positionWorld.normalize()
      // 渐变区间要**比画面上能看到的角度范围宽**：原来 -0.10~0.55 太窄，
      // 天顶色在画面顶部 1/10 处就饱和了 ⇒ 天上出现一道硬缝。
      // 现在拉到 -0.14~0.95，整片天从地平线到天顶是连续过渡。
      const skyGrad = smoothstep(float(-0.14), float(0.95), viewDir.y)
      const skyNode = mix(uSkyHorizon, uSkyTop, skyGrad)

      // 满星时仍保留一层夜空渐变，不把地平线也替换成星图的纯黑底。
      const haze = mix(vec3(.012,.023,.052), vec3(.002,.004,.015), skyGrad)
        .mul(float(1).sub(uVacuumNight)).mul(float(1).sub(uSkyBlend))
      scene.backgroundNode = map ? mix(skyNode, texture(map, finalUVs).rgb.mul(uniforms.uIntensity).add(haze), uStarIntensity) : skyNode
    }
    return () => {
      scene.backgroundNode = null
    }
  }, [scene, map, uniforms])


  return null
})
