<template>
  <section id="venue-preview">
    <div class="wrap">
      <div class="head reveal">
        <div>
          <div class="eyebrow">World</div>
          <h2>{{ t('月下会场 · 先行掠影') }}</h2>
          <p class="lead">{{ t('两座为她筑起的月夜世界——2D 俯视探索小镇与 WebGPU 3D 霜月疆域。收集邀请函、乘坐至东列车，或乘月亮船驶向星夜彼岸。') }}</p>
        </div>
        <div class="head-actions">
          <!-- 会场入口暂不对外开放（正式开放时可在此恢复 2D / 3D 会场跳转按钮） -->
          <span class="badge-soon gold">
            <i class="dot" aria-hidden="true"></i>
            {{ t('2D & 3D 互动会场 · 1月14日正式开启') }}
          </span>
        </div>
      </div>

      <div
        class="showcase reveal"
        role="region"
        aria-roledescription="carousel"
        :aria-label="t('月下会场 · 先行掠影')"
        @mouseenter="hoverPaused = true"
        @mouseleave="hoverPaused = false"
        @focusin="hoverPaused = true"
        @focusout="hoverPaused = false"
      >
        <div class="controls">
          <button
            type="button"
            class="ctrl-btn"
            :aria-label="t('上一张场景')"
            @click="step(-1)"
          >‹</button>
          <button
            type="button"
            class="ctrl-btn"
            :aria-label="t('下一张场景')"
            @click="step(1)"
          >›</button>
        </div>

        <div
          ref="trackRef"
          class="track"
          tabindex="0"
          role="group"
          :aria-label="t('月下会场 · 先行掠影')"
          @scroll.passive="onScroll"
        >
          <figure
            v-for="(slide, idx) in SLIDES"
            :key="slide.key"
            class="slide"
            role="group"
            aria-roledescription="slide"
            :aria-label="t(`第 ${idx + 1} / ${SLIDES.length} 张：${t(slide.title)}`)"
          >
            <img
              :src="slide.img"
              :alt="t(slide.title)"
              width="1280"
              height="720"
              loading="lazy"
              decoding="async"
            />
            <figcaption class="caption">
              <span class="realm">{{ slide.realm }}</span>
              <h3>{{ t(slide.title) }}</h3>
              <p>{{ t(slide.desc) }}</p>
            </figcaption>
          </figure>
        </div>

        <p class="visually-hidden" role="status" aria-live="polite">{{ liveAnnouncement }}</p>

        <div class="bar">
          <nav class="markers" :aria-label="t('选择预览场景')">
            <button
              v-for="(slide, idx) in SLIDES"
              :key="slide.key"
              type="button"
              class="marker"
              :aria-label="t(slide.title)"
              :aria-current="activeIndex === idx ? 'true' : undefined"
              @click="scrollToSlide(idx)"
            >
              <span class="pill"></span>
            </button>
          </nav>

          <button
            type="button"
            class="pause-btn"
            :aria-label="t(autoPaused ? '自动轮播' : '暂停轮播')"
            :title="t(autoPaused ? '自动轮播' : '暂停轮播')"
            @click="autoPaused = !autoPaused"
          >
            <span aria-hidden="true">{{ autoPaused ? '▶' : '❚❚' }}</span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import imgMoonpath from '../assets/showcase/moonpath.webp'
import imgShallows from '../assets/showcase/shallows.webp'
import imgStarship from '../assets/showcase/starship.webp'
import imgMailbox from '../assets/showcase/mailbox.webp'
import { useI18n } from '../i18n'

const { t } = useI18n()

const SLIDES = [
  {
    key: 'moonpath',
    realm: '3D WEBGPU · FROSTMOON',
    title: '银月荒原 · 霜月环线',
    desc: '3D WebGPU 会场 · 至东列车与月亮船星夜往返',
    img: imgMoonpath,
  },
  {
    key: 'shallows',
    realm: 'MOONLIT REALM · SHOALS',
    title: '流光浅滩 · 伴月同行',
    desc: '星辉倒映的月下长滩，聆听夜色与潮汐的低语',
    img: imgShallows,
  },
  {
    key: 'starship',
    realm: '2D & 3D · STARSHIP MEADOW',
    title: '星船草甸 · 远空遗迹',
    desc: '坠落花海的银翼飞船，与伙伴们在此驻足守望',
    img: imgStarship,
  },
  {
    key: 'mailbox',
    realm: '2D PHASER · CELEBRATION TOWN',
    title: '林间信箱 · 五封邀约',
    desc: '2D 庆典小镇 · 投递生日请柬，召集伙伴共赴盛宴',
    img: imgMailbox,
  },
]

const trackRef = ref(null)
const activeIndex = ref(0)
const autoPaused = ref(false)
const hoverPaused = ref(false)
const liveAnnouncement = ref('')

let scrollRaf = null
let settleTimer = null
let autoTimer = null
let reducedMotion = false
let mqMotion = null

function prefersSmooth() {
  return !reducedMotion
}

function scrollToSlide(index, announce = true) {
  const track = trackRef.value
  if (!track) return
  const count = SLIDES.length
  const next = ((index % count) + count) % count
  const targetChild = track.children[next]
  if (!targetChild) return
  activeIndex.value = next
  const offset = targetChild.offsetLeft - track.offsetLeft
  track.scrollTo({
    left: offset,
    behavior: prefersSmooth() ? 'smooth' : 'auto',
  })
  if (announce) {
    liveAnnouncement.value = t(`第 ${next + 1} / ${count} 张：${t(SLIDES[next].title)}`)
  }
}

function step(delta) {
  scrollToSlide(activeIndex.value + delta, true)
}

function computeNearest() {
  const track = trackRef.value
  if (!track || !track.children.length) return 0
  const center = track.scrollLeft + track.clientWidth / 2
  let best = 0
  let bestDist = Infinity
  for (let i = 0; i < track.children.length; i++) {
    const el = track.children[i]
    const elCenter = el.offsetLeft - track.offsetLeft + el.clientWidth / 2
    const dist = Math.abs(center - elCenter)
    if (dist < bestDist) {
      bestDist = dist
      best = i
    }
  }
  return best
}

function onScroll() {
  if (!scrollRaf) {
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null
      activeIndex.value = computeNearest()
    })
  }
  if (settleTimer) clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    const idx = computeNearest()
    activeIndex.value = idx
    liveAnnouncement.value = t(`第 ${idx + 1} / ${SLIDES.length} 张：${t(SLIDES[idx].title)}`)
  }, 180)
}

function startAutoTimer() {
  stopAutoTimer()
  autoTimer = setInterval(() => {
    if (document.hidden || autoPaused.value || hoverPaused.value || reducedMotion) return
    scrollToSlide(activeIndex.value + 1, false)
  }, 5600)
}

function stopAutoTimer() {
  if (autoTimer) {
    clearInterval(autoTimer)
    autoTimer = null
  }
}

function onMotionChange(e) {
  reducedMotion = !!e.matches
  if (reducedMotion) autoPaused.value = true
}

onMounted(() => {
  mqMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  reducedMotion = mqMotion.matches
  if (reducedMotion) autoPaused.value = true
  if (mqMotion.addEventListener) mqMotion.addEventListener('change', onMotionChange)
  startAutoTimer()
})

onBeforeUnmount(() => {
  stopAutoTimer()
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  if (settleTimer) clearTimeout(settleTimer)
  if (mqMotion && mqMotion.removeEventListener) mqMotion.removeEventListener('change', onMotionChange)
})
</script>

<style scoped>
.head{
  display:flex;align-items:flex-end;justify-content:space-between;gap:28px;flex-wrap:wrap;
  margin-bottom:28px;
}
.head .lead{margin-bottom:0}
.head-actions{
  display:flex;flex-direction:column;align-items:flex-end;gap:12px;flex:none;
}
.head-actions .btn:hover:not(:disabled) .arr{transform:translate(4px,-2px)}
.badge-soon{
  display:inline-flex;align-items:center;gap:8px;
  font-size:12.5px;letter-spacing:.15em;color:var(--ink-dim);
  padding:7px 16px;border-radius:99px;
  border:1px solid rgba(157,184,232,.24);
  background:rgba(157,184,232,.06);
}
.badge-soon .dot{
  width:6px;height:6px;border-radius:50%;background:var(--blue);
  box-shadow:0 0 10px var(--blue);
}
.badge-soon.gold{
  color:var(--gold);
  border-color:rgba(230,200,138,.36);
  background:linear-gradient(135deg,rgba(230,200,138,.1),rgba(157,184,232,.05));
  box-shadow:0 6px 24px rgba(5,8,20,.35);
}
.badge-soon.gold .dot{
  background:var(--gold);
  box-shadow:0 0 10px var(--gold);
}

/* 画廊容器 */
.showcase{
  position:relative;
  border:1px solid rgba(194,211,246,.22);
  border-radius:20px;
  overflow:hidden;
  background:rgba(8,12,26,.78);
  box-shadow:0 24px 64px rgba(2,4,10,.55);
}
.track{
  display:flex;
  overflow-x:auto;
  scroll-snap-type:x mandatory;
  overscroll-behavior-x:contain;
  scrollbar-width:none;
  touch-action:manipulation;
  outline:none;
  @media (prefers-reduced-motion: no-preference) {
    scroll-behavior:smooth;
  }
}
.track::-webkit-scrollbar{display:none}
.showcase:has(.track:focus-visible){
  outline:2px solid var(--gold);
  outline-offset:3px;
}
.slide{
  position:relative;
  flex:0 0 100%;
  aspect-ratio:16 / 9;
  max-height:540px;
  scroll-snap-align:center;
  overflow:hidden;
}
.slide img{
  width:100%;height:100%;object-fit:cover;display:block;
  transition:transform .9s cubic-bezier(.2,.6,.2,1);
}
@media (prefers-reduced-motion: no-preference) {
  .showcase:hover .slide img{transform:scale(1.02)}
}
.slide::after{
  content:"";position:absolute;inset:0;pointer-events:none;
  background:
    linear-gradient(180deg, rgba(5,7,15,.14) 0%, rgba(5,7,15,.05) 42%, rgba(5,7,15,.82) 88%, rgba(5,7,15,.94) 100%);
}
.caption{
  position:absolute;left:36px;right:36px;bottom:54px;z-index:2;
  max-width:620px;
}
.realm{
  display:inline-block;font-size:11px;letter-spacing:.28em;color:var(--gold);
  margin-bottom:8px;text-shadow:0 1px 10px rgba(5,7,15,.9);
}
.caption h3{
  font-size:clamp(20px,2.8vw,28px);letter-spacing:.08em;color:#fff;
  margin-bottom:6px;text-shadow:0 2px 16px rgba(5,7,15,.9);
}
.caption p{
  font-size:14px;color:rgba(232,236,244,.84);
  text-shadow:0 1px 10px rgba(5,7,15,.9);
}

/* 左右切换按钮 */
.controls{
  position:absolute;inset:0 16px;z-index:3;
  display:flex;align-items:center;justify-content:space-between;
  pointer-events:none;
}
.ctrl-btn{
  pointer-events:auto;touch-action:manipulation;
  width:42px;height:42px;border-radius:50%;cursor:pointer;
  border:1px solid rgba(194,211,246,.32);
  background:rgba(10,15,32,.62);color:var(--moon);
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
  font-size:22px;line-height:1;display:grid;place-items:center;
  transition:color .25s,border-color .25s,background .25s,transform .25s;
}
.ctrl-btn:hover{
  color:var(--gold);border-color:rgba(230,200,138,.6);
  background:rgba(14,22,46,.85);transform:scale(1.06);
}
.ctrl-btn:focus-visible{outline:2px solid var(--gold);outline-offset:2px}

/* 底部指示条 + 暂停按钮（符合 WCAG 2.5.8 24px 触控热区 & 2.2.2 自动轮播暂停控件） */
.bar{
  position:absolute;left:28px;right:28px;bottom:14px;z-index:3;
  display:flex;align-items:center;justify-content:space-between;
}
.markers{display:flex;align-items:center;gap:4px}
.marker{
  width:30px;height:28px;padding:0;border:0;background:none;
  display:grid;place-items:center;cursor:pointer;touch-action:manipulation;
}
.marker .pill{
  width:14px;height:4px;border-radius:99px;
  background:rgba(226,233,250,.36);
  transition:width .3s,background .3s,box-shadow .3s;
}
.marker:hover .pill{background:rgba(226,233,250,.7)}
.marker[aria-current="true"] .pill{
  width:26px;background:var(--gold);
  box-shadow:0 0 10px rgba(230,200,138,.65);
}
.marker:focus-visible{outline:2px solid var(--gold);outline-offset:1px;border-radius:6px}

.pause-btn{
  width:30px;height:30px;border-radius:50%;cursor:pointer;touch-action:manipulation;
  border:1px solid rgba(194,211,246,.28);
  background:rgba(10,15,32,.58);color:rgba(226,233,250,.82);
  font-size:10px;display:grid;place-items:center;
  transition:color .25s,border-color .25s;
}
.pause-btn:hover{color:var(--gold);border-color:rgba(230,200,138,.55)}
.pause-btn:focus-visible{outline:2px solid var(--gold);outline-offset:2px}

@media(max-width:860px) and (orientation:portrait){
  .head-actions{align-items:flex-start;width:100%}
  .slide{aspect-ratio:4 / 3}
  .caption{left:20px;right:20px;bottom:48px}
  .caption p{font-size:13px}
  .controls{inset:0 10px}
  .ctrl-btn{width:36px;height:36px;font-size:19px}
  .bar{left:16px;right:16px;bottom:10px}
}
</style>
