<template>
  <canvas id="sky" ref="canvasRef" aria-hidden="true"></canvas>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'

const canvasRef = ref(null)
let ctx = null
let parts = []
let stars = []
let rafId = null
let reducedMotion = false
let mqMotion = null

function seedStars() {
  /* 用归一化坐标 (nx, ny) 存储星星，窗口缩放拉宽后自动铺满全屏，不会出现右侧黑边无星 */
  stars = Array.from({ length: 84 }, () => ({
    nx: Math.random(),
    ny: Math.random() * 0.82,
    r: Math.random() * 1.15 + 0.22,
    a: Math.random() * 0.72 + 0.16,
    t: Math.random() * 6.28,
  }))
}

function resize() {
  const sky = canvasRef.value
  if (!sky || !ctx) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  sky.width = window.innerWidth * dpr
  sky.height = window.innerHeight * dpr
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (reducedMotion) renderScene(false)
}

/* 霜粒 / 光羽 */
class Part {
  constructor(init) {
    this.reset(init)
  }
  reset(init) {
    this.x = Math.random() * window.innerWidth
    this.y = init ? -20 - Math.random() * window.innerHeight * 0.4 : Math.random() * window.innerHeight
    this.v = 0.25 + Math.random() * 0.6
    this.size = 0.6 + Math.random() * 2.1
    this.rot = Math.random() * Math.PI * 2
    this.rv = (Math.random() - .5) * 0.01
    this.a = 0.10 + Math.random() * 0.35
    this.flick = Math.random() * Math.PI * 2
    this.isFeather = Math.random() < 0.16
  }
  draw(advance) {
    if (advance) {
      this.y += this.v * (this.isFeather ? 0.55 : 1)
      this.x += Math.sin(this.y * 0.008 + this.flick) * 0.35
      this.rot += this.rv
      if (this.y > window.innerHeight + 10) this.reset(true)
    }
    ctx.save()
    ctx.translate(this.x, this.y)
    ctx.rotate(this.rot)
    const pulse = advance ? (0.7 + 0.3 * Math.sin(performance.now() * 0.001 + this.flick)) : 0.85
    ctx.globalAlpha = this.a * pulse
    if (this.isFeather) {
      ctx.beginPath()
      ctx.moveTo(0, -3.4); ctx.quadraticCurveTo(3, 0, 0, 3.4); ctx.quadraticCurveTo(-3, 0, 0, -3.4)
      ctx.fillStyle = '#cddcf5'
      ctx.fill()
    } else {
      ctx.beginPath()
      ctx.arc(0, 0, this.size, 0, Math.PI * 2)
      ctx.fillStyle = '#dfe7f6'
      ctx.fill()
    }
    ctx.restore()
  }
}

function renderScene(advance = true) {
  if (!ctx) return
  const w = window.innerWidth
  const h = window.innerHeight
  ctx.clearRect(0, 0, w, h)
  const bg = ctx.createLinearGradient(0, 0, 0, h)
  bg.addColorStop(0, 'rgba(5,7,15,.32)')
  bg.addColorStop(0.5, 'rgba(5,7,15,0)')
  bg.addColorStop(1, 'rgba(5,7,15,.38)')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)

  for (const s of stars) {
    if (advance) s.t += 0.01
    ctx.globalAlpha = s.a * (0.6 + 0.4 * Math.sin(s.t)) * 0.8
    ctx.beginPath()
    ctx.arc(s.nx * w, s.ny * h, s.r, 0, Math.PI * 2)
    ctx.fillStyle = '#dbe4f5'
    ctx.fill()
  }
  ctx.globalAlpha = 1
  for (const p of parts) p.draw(advance)
}

function loop() {
  renderScene(true)
  rafId = requestAnimationFrame(loop)
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
}

function syncAnimationState() {
  if (document.hidden || reducedMotion) {
    stopLoop()
    if (!document.hidden && reducedMotion) renderScene(false)
  } else if (!rafId) {
    rafId = requestAnimationFrame(loop)
  }
}

function onMotionChange(e) {
  reducedMotion = !!e.matches
  syncAnimationState()
}

onMounted(() => {
  ctx = canvasRef.value.getContext('2d')
  mqMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  reducedMotion = mqMotion.matches
  seedStars()
  for (let i = 0; i < 46; i++) parts.push(new Part(false))
  resize()
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', syncAnimationState)
  if (mqMotion.addEventListener) mqMotion.addEventListener('change', onMotionChange)
  syncAnimationState()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', resize)
  document.removeEventListener('visibilitychange', syncAnimationState)
  if (mqMotion && mqMotion.removeEventListener) mqMotion.removeEventListener('change', onMotionChange)
  stopLoop()
})
</script>
