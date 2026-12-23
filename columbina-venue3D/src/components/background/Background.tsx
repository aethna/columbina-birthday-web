import * as THREE from 'three'
import { useMemo, useEffect, memo, useState } from 'react'
import { useThree } from '@react-three/fiber'
import { texture, equirectUV, uniform, mx_rotate3d, vec3, positionWorld, float, mix, smoothstep, dot, atan, sin } from 'three/tsl'
import { basisLoader } from '@core/hooks/useKTX2Texture'
import { qualityProfile } from '../../core/quality'
import { CameraMode, useGameStore } from '../../core/store/gameStore'
import { uTime, uStarIntensity, uSkyTop, uSkyHorizon, uVacuumNight, uSkyBlend, uSunDir } from '../../core/shaders/uniforms';
import {
  PLANET_AIR_BAND_AZ,
  PLANET_AIR_BAND_BASE,
  PLANET_AIR_BAND_COLOR,
  PLANET_AIR_BAND_STRENGTH,
  PLANET_AIR_HALO_COLOR,
  PLANET_AIR_HALO_INNER_COS,
  PLANET_AIR_HALO_OUTER_COS,
  PLANET_AIR_HALO_STRENGTH,
  uPlanetAir,
  uPlanetAirDir,
} from './planetAir'
import { loadMoonCloudTexture, moonCloudLayer, dayCloudLayer } from './cloudBank'

export const Background = memo(function Background({ intensity, axis, speed }: { intensity: number, axis: [number, number, number], speed: number }) {
  const { scene, gl } = useThree()

  const uniforms = useMemo(() => ({
    uIntensity: uniform(0.1),
    uSpeed: uniform(0.05),
    uAxis: uniform(vec3(0, 1, 0)),
  }), [])

  const cameraMode = useGameStore((state) => state.cameraMode);
  const [map, setMap] = useState<THREE.Texture | null>(null)
  const [cloudMap, setCloudMap] = useState<THREE.Texture | null>(null)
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

  // 月夜云图：异步加载，失败只警告并保留无云夜空（不阻塞启动、不额外 pass）。
  useEffect(() => {
    let active = true, loaded: THREE.Texture | null = null
    Promise.resolve().then(async () => {
      if (!active) return
      const t = await loadMoonCloudTexture()
      if (!active) { t.dispose(); return }
      loaded = t
      setCloudMap(t)
    }).catch(err=>console.warn('[sky] 月夜云图不可用，保留无云夜空',err))
    return () => { active=false; loaded?.dispose() }
  }, [])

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
      // P2 全景夜色：只在会场夜间且非真空时叠「靛蓝紫天顶 → 柔和银蓝地平线」的
      // 动画电影式夜空层；白昼（uStarIntensity=0 / uSkyBlend=1）与月面真空
      // （uVacuumNight=1）的旧路径逐项保持不变。夜层乘 (1-uSkyBlend)，随晨昏连续淡出。
      const nightW = float(1).sub(uSkyBlend).mul(float(1).sub(uVacuumNight))
      const lowMix = smoothstep(float(-0.02), float(0.26), viewDir.y)
      const highMix = smoothstep(float(0.18), float(0.86), viewDir.y)
      // 深靛蓝夜空：压住灰绿底、保留蓝通道的透明感，与暖色地景拉开深浅。
      const nightHorizon = vec3(0.030, 0.056, 0.152)
      const nightMid = vec3(0.013, 0.026, 0.108)
      const nightZenith = vec3(0.010, 0.013, 0.070)
      const nightGrad = mix(
        mix(nightHorizon, nightMid, lowMix),
        nightZenith,
        highMix,
      )
      // 月光方向宽光晕（沿 uSunDir）：只用多个连续幂次叠出柔和衰减，不建实体月亮。
      // dot 先 max(0)，负半球严格为 0，光晕不会在背面/天顶翻出鬼影。
      const sunDot = dot(viewDir, uSunDir).max(0)
      const s2 = sunDot.mul(sunDot)
      const s4 = s2.mul(s2)
      const s8 = s4.mul(s4)
      const s16 = s8.mul(s8)
      const s32 = s16.mul(s16)
      const halo = s4.mul(0.045).add(s16.mul(0.040)).add(s32.mul(0.025))
      const moonGlow = vec3(0.55, 0.72, 0.95).mul(halo)
      // 地平线靠月亮方位微微抬一层银蓝，背月侧留靛蓝紫；用 2D 方位点积避免竖直方向偏色。
      const moonAz = dot(
        vec3(viewDir.x, float(0.0), viewDir.z),
        vec3(uSunDir.x, float(0.0), uSunDir.z),
      ).max(0)
      const lowSky = float(1).sub(smoothstep(float(-0.02), float(0.30), viewDir.y))
      const horizonGlow = vec3(0.060, 0.112, 0.188)
        .mul(moonAz.mul(moonAz))
        .mul(lowSky)
        .mul(0.48)
      const nightSky = nightGrad.add(moonGlow).add(horizonGlow)

      // 提瓦特星球外晕：方向来自 MoonProps 每帧写入的世界系「相机→球心」单位向量（世界轴，不随相机
      // 平移/朝向漂移）；smoothstep 在外缘严格归零、向内单调变亮，只有柔光晕，不画实体圆盘/硬环。
      // 星球隐藏（earth=0 / moon=0 / sky=fe）或 ?airglow=0 时 uPlanetAir=0 ⇒ 整项为 0（无鬼影）；
      // 随 nightW 在白天/真空连续淡出，原有月光晕（uSunDir）与本项互不影响。
      const planetDot = dot(viewDir, uPlanetAirDir)
      const planetHaloBase = smoothstep(float(PLANET_AIR_HALO_OUTER_COS), float(PLANET_AIR_HALO_INNER_COS), planetDot)
      const planetHalo = planetHaloBase.mul(planetHaloBase).mul(uPlanetAir).mul(PLANET_AIR_HALO_STRENGTH)
      const planetGlow = vec3(
        PLANET_AIR_HALO_COLOR[0],
        PLANET_AIR_HALO_COLOR[1],
        PLANET_AIR_HALO_COLOR[2],
      ).mul(planetHalo)
      // 低空非对称淡薰衣草蓝空气色带：沿星球水平方位略偏（背侧弱、迎侧强），复用 lowSky 连续低仰角衰减。
      const planetAz = dot(
        vec3(viewDir.x, float(0.0), viewDir.z),
        vec3(uPlanetAirDir.x, float(0.0), uPlanetAirDir.z),
      ).max(0)
      const airBand = vec3(
        PLANET_AIR_BAND_COLOR[0],
        PLANET_AIR_BAND_COLOR[1],
        PLANET_AIR_BAND_COLOR[2],
      ).mul(
        lowSky
          .mul(planetAz.mul(planetAz).mul(PLANET_AIR_BAND_AZ).add(PLANET_AIR_BAND_BASE))
          .mul(PLANET_AIR_BAND_STRENGTH)
          .mul(uPlanetAir),
      )
      const nightBase = nightSky.add(planetGlow).add(airBand).mul(nightW)
      // 白昼权重：白天（uSkyBlend=1）且非真空、非星图/真空区、airglow 开时为 1；
      // 夜晚 uSkyBlend=0 ⇒ 0（夜间路径逐项不变）；真空/星图区由 (1-uStarIntensity)、(1-uVacuumNight) 关掉。
      const dayW = uSkyBlend.mul(float(1).sub(uVacuumNight)).mul(float(1).sub(uStarIntensity)).mul(uPlanetAir)
      // 白昼上半天域：沿仰角抬出深蔚蓝/青蓝两层互补天光（缓慢方位谐波做明暗），
      // 在地平线附近平滑归零，保留下半天际线与雾的衔接。纯加法，不改 skyNode 的原渐变与夜色分支。
      const dayAz = atan(viewDir.x, viewDir.z.add(1e-5))
      const dayUp = smoothstep(float(-0.02), float(0.42), viewDir.y)
      const daySwell = sin(dayAz.mul(2.0).sub(0.7)).mul(0.5).add(0.5)
      const dayRipple = sin(dayAz.mul(3.0).add(viewDir.y.mul(4.6))).mul(0.5).add(0.5)
      const dayDeep = vec3(0.022, 0.095, 0.300)
      const dayCyan = vec3(0.014, 0.105, 0.080)
      const daySky = mix(dayCyan, dayDeep, daySwell)
        .mul(dayRipple.mul(0.5).add(0.5))
        .mul(dayUp)
        .mul(dayW)
      // 月夜云层：黑底加色贴图按世界球面视线方向镜像平铺 6 周期；白昼/真空由 nightW 连续淡出。
      // 白昼云层复用同一次采样（toVar 固化，避免重复采样），由线性亮度推出白云顶/青蓝云影。
      const cloudSample = cloudMap ? moonCloudLayer(viewDir, cloudMap).toVar() : null
      const cloudLayer = cloudSample ? cloudSample.mul(nightW) : null
      const dayCloud = cloudSample ? dayCloudLayer(cloudSample, dayW) : null
      if (map) {
        const starMap = texture(map, finalUVs).rgb.mul(uniforms.uIntensity).add(nightBase)
        scene.backgroundNode = mix(skyNode, starMap, uStarIntensity)
      } else {
        // 星图未就绪/加载失败时也给出夜色层；真空夜回退到原 skyNode（仅星点）。
        scene.backgroundNode = mix(skyNode, mix(skyNode, nightSky, nightW), uStarIntensity)
      }
      scene.backgroundNode = (scene.backgroundNode as any).add(daySky)
      if (cloudLayer) scene.backgroundNode = (scene.backgroundNode as any).add(cloudLayer)
      if (dayCloud) scene.backgroundNode = (scene.backgroundNode as any).add(dayCloud)
    }
    return () => {
      scene.backgroundNode = null
    }
  }, [scene, map, cloudMap, uniforms])


  return null
})
