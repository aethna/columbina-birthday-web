<template>
  <header id="top" class="hero" ref="heroRef">
    <!-- 首屏 LCP 背景层：LQIP 极速底图 + 响应式 AVIF/WebP 原生 <picture> + fetchpriority="high" -->
    <div class="hero-bg" :style="{ backgroundImage: `url(${HERO_LQIP})` }" aria-hidden="true">
      <picture>
        <source
          type="image/avif"
          :srcset="`${hero2kAvif} 1920w, ${hero4kAvif} 4096w`"
          sizes="100vw"
        />
        <source
          type="image/webp"
          :srcset="`${hero2kWebp} 1920w, ${hero4kWebp} 4096w`"
          sizes="100vw"
        />
        <img
          class="hero-bg-img"
          :class="{ loaded: bgLoaded }"
          :src="hero4kWebp"
          alt=""
          width="4096"
          height="2304"
          fetchpriority="high"
          decoding="async"
          @load="bgLoaded = true"
        />
      </picture>
      <div class="hero-shade"></div>
    </div>

    <div class="hero-top" ref="topRef">
      <div class="hero-top-inner">
        <h1 class="title" ref="titleRef">
          <picture v-if="isEnglish" key="en">
            <source :srcset="logoEnAvif" type="image/avif" />
            <img
              class="title-logo"
              :src="logoEnWebp"
              :alt="t('新月再梦听羽生 · 哥伦比娅生日会')"
              width="1280"
              height="452"
              draggable="false"
            />
          </picture>
          <picture v-else key="zh">
            <source :srcset="logoZhAvif" type="image/avif" />
            <img
              class="title-logo"
              :src="logoZhWebp"
              :alt="t('新月再梦听羽生 · 哥伦比娅生日会')"
              width="1280"
              height="452"
              draggable="false"
            />
          </picture>
        </h1>
        <div class="flourish">{{ t('愿此月夜，献予哥伦比娅') }}</div>
      </div>
    </div>

    <div class="countdown" id="countdown" ref="countdownRef" v-show="!done">
      <div class="cd-item">
        <div class="cd-num-box">
          <Transition name="cd-tick" mode="out-in">
            <span class="cd-num" id="cd-d" :key="d">{{ d }}</span>
          </Transition>
        </div>
        <div class="cd-label">{{ t('天') }}</div>
      </div>
      <div class="cd-sep">·</div>
      <div class="cd-item">
        <div class="cd-num-box">
          <Transition name="cd-tick" mode="out-in">
            <span class="cd-num" id="cd-h" :key="h">{{ h }}</span>
          </Transition>
        </div>
        <div class="cd-label">{{ t('时') }}</div>
      </div>
      <div class="cd-sep">·</div>
      <div class="cd-item">
        <div class="cd-num-box">
          <Transition name="cd-tick" mode="out-in">
            <span class="cd-num" id="cd-m" :key="m">{{ m }}</span>
          </Transition>
        </div>
        <div class="cd-label">{{ t('分') }}</div>
      </div>
      <div class="cd-sep">·</div>
      <div class="cd-item cd-sec">
        <div class="cd-num-box">
          <Transition name="cd-tick" mode="out-in">
            <span class="cd-num" id="cd-s" :key="s">{{ s }}</span>
          </Transition>
        </div>
        <div class="cd-label">{{ t('秒') }}</div>
      </div>
    </div>

    <div class="cd-done" id="cdDone" ref="doneRef" v-show="done">{{ t('☾ 生日会已经开始 ❋') }}</div>

    <button
      type="button"
      class="scroll-hint"
      ref="hintRef"
      :aria-label="t('滚动至企划介绍')"
      @click="scrollToIntro"
    >
      <span class="scroll-hint-inner">{{ t('↓向 下↓') }}<span class="line"></span></span>
    </button>
  </header>
</template>

<script setup>
import { ref, nextTick, watch, onMounted, onBeforeUnmount } from 'vue'
import { HERO_LQIP } from '../assets/heroLqip.js'
import hero2kAvif from '../assets/hero_2k.avif'
import hero4kAvif from '../assets/hero_4k.avif'
import hero2kWebp from '../assets/hero_2k.webp'
import hero4kWebp from '../assets/hero_4k.webp'
import logoZhAvif from '../assets/hero-logo-cn.avif'
import logoZhWebp from '../assets/hero-logo-cn.webp'
import logoEnAvif from '../assets/hero-logo-en.avif'
import logoEnWebp from '../assets/hero-logo-en.webp'
import { useI18n } from '../i18n.js'
import { useCountdown } from '../composables/useCountdown'

const { t, isEnglish, locale } = useI18n()
const bgLoaded = ref(false)

/* 标题：cover 映射动态定位（基于 4096×2304 原图） */
const ORIG_W = 4096, ORIG_H = 2304
const NECK = { x: 0.5151, y: 0.44 }

const heroRef = ref(null)
const titleRef = ref(null)
const topRef = ref(null)
const countdownRef = ref(null)
const doneRef = ref(null)
const hintRef = ref(null)

const { d, h, m, s, done } = useCountdown()

function placeTitle() {
  const hero = heroRef.value
  if (!hero || !titleRef.value || !topRef.value) return
  const Wc = hero.clientWidth, Hc = hero.clientHeight
  const scale = Math.max(Wc / ORIG_W, Hc / ORIG_H)
  const dispW = Wc / scale, dispH = Hc / scale
  const ox = (ORIG_W - dispW) / 2, oy = (ORIG_H - dispH) / 2
  const cx = (NECK.x * ORIG_W - ox) * scale
  const cy = (NECK.y * ORIG_H - oy) * scale
  const ts = parseFloat(getComputedStyle(titleRef.value).fontSize)
  topRef.value.style.left = cx + 'px'
  topRef.value.style.top = (cy - ts) + 'px'
}

/* 滚动提示：中心对齐倒计时 */
function alignHint() {
  const cd = countdownRef.value
  const doneEl = doneRef.value
  const hint = hintRef.value
  const hero = heroRef.value
  if (!hint || !hero) return
  const refEl = (cd && cd.offsetWidth > 0) ? cd : doneEl
  if (!refEl) return
  /* alignHint relies on CSS left: 50% + translateX(-50%) when countdown is centered,
     so measure countdown center only after layout is stable */
  const hr = hero.getBoundingClientRect()
  const rr = refEl.getBoundingClientRect()
  if (rr.width > 0 && hr.width > 0) {
    hint.style.left = (rr.left - hr.left + rr.width / 2) + 'px'
  }
}

function onResize() {
  placeTitle()
  alignHint()
}

function scrollToIntro() {
  const el = document.getElementById('about')
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/* 切换语言后倒计时宽度会变化，重新对齐底部提示 */
watch(locale, () => nextTick(onResize))

onMounted(() => {
  const img = heroRef.value?.querySelector('.hero-bg-img')
  if (img && img.complete) bgLoaded.value = true
  placeTitle()
  alignHint()
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
})
</script>

<style scoped>
/* ---------- HERO ---------- */
.hero{
  position:relative;
  min-height:100vh;display:flex;flex-direction:column;align-items:center;text-align:center;
  padding:0 24px;
  overflow:hidden;
}
.hero-bg{
  position:absolute;inset:0;z-index:0;
  background-repeat:no-repeat;background-position:center;background-size:cover;
  pointer-events:none;
}
.hero-bg picture{display:contents}
.hero-bg-img{
  width:100%;height:100%;object-fit:cover;object-position:center;display:block;
  opacity:0;transition:opacity .7s cubic-bezier(.2,.6,.2,1);
}
.hero-bg-img.loaded{opacity:1}
.hero-shade{
  position:absolute;inset:0;
  background:linear-gradient(180deg, rgba(5,7,15,.52) 0%, rgba(5,7,15,.10) 32%, rgba(5,7,15,.08) 58%, rgba(5,7,15,.62) 86%, rgba(5,7,15,.92) 100%);
}
.hero-top{
  position:absolute;z-index:3;
  transform:translate(-50%,-50%);
  left:50%;top:50%;
  pointer-events:none;
}
.hero-top-inner{
  @media (prefers-reduced-motion: no-preference) {
    animation:rise 1.5s cubic-bezier(.2,.6,.2,1) both;
  }
}
.hero .title{
  font-size:clamp(26px,4.2vw,44px);letter-spacing:.16em;line-height:1.3;
  filter:drop-shadow(0 3px 14px rgba(5,7,15,.85));
}
.hero .title-logo{
  display:block;width:min(520px,82vw);height:auto;margin:0 auto;
  filter:drop-shadow(0 6px 24px rgba(5,7,15,.9));
  -webkit-user-drag:none;user-select:none;
}
.hero .flourish{
  margin:16px 0 0;display:flex;align-items:center;justify-content:center;gap:14px;
  color:#f4f7ff;font-size:14px;font-weight:600;letter-spacing:.14em;
  text-shadow:0 2px 12px rgba(5,7,15,.95),0 0 20px rgba(205,222,255,.38);
}
.hero .flourish::before,.hero .flourish::after{content:"";width:46px;height:1px;background:linear-gradient(90deg,transparent,#e2eafc)}
.hero .flourish::after{background:linear-gradient(90deg,#e2eafc,transparent)}
@keyframes rise{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}

/* 倒计时 + 秒数轻翻牌微动效 */
.countdown{
  position:relative;z-index:3;
  margin-top:auto;margin-bottom:84px;
  display:flex;gap:clamp(14px,3vw,34px);justify-content:center;flex-wrap:wrap;
  @media (prefers-reduced-motion: no-preference) {
    animation:rise 1.5s .55s cubic-bezier(.2,.6,.2,1) both;
  }
}
.cd-item{min-width:86px;position:relative}
.cd-num-box{
  display:grid;place-items:center;min-height:1.18em;
  font-size:clamp(32px,4.6vw,52px);
}
.cd-num{
  display:inline-block;
  font-family:var(--serif);line-height:1.15;
  color:#fff;text-shadow:0 2px 16px rgba(5,7,15,.95),0 0 44px rgba(255,255,255,.25);
  font-variant-numeric:tabular-nums;
}
.cd-sec .cd-num{
  color:var(--moon);
  text-shadow:0 2px 16px rgba(5,7,15,.95),0 0 36px rgba(230,200,138,.36);
}
@media (prefers-reduced-motion: no-preference) {
  .cd-tick-enter-active,.cd-tick-leave-active{
    transition:opacity .22s cubic-bezier(.2,.7,.2,1),transform .22s cubic-bezier(.2,.7,.2,1);
  }
  .cd-tick-enter-from{opacity:0;transform:translateY(8px) scale(.96)}
  .cd-tick-leave-to{opacity:0;transform:translateY(-8px) scale(.96)}
}
.cd-label{font-size:12px;letter-spacing:.34em;color:#c6cfe2;text-shadow:0 1px 8px rgba(5,7,15,.9);margin-top:6px}
.cd-sep{align-self:center;font-family:var(--serif);color:var(--gold);font-size:clamp(20px,2.8vw,30px);transform:translateY(-8px);text-shadow:0 2px 10px rgba(5,7,15,.9)}
.cd-done{
  position:relative;z-index:3;
  margin-top:auto;margin-bottom:68px;
  font-family:var(--serif);
  font-size:clamp(24px,3.6vw,40px);
  letter-spacing:.14em;color:var(--moon);
  text-shadow:0 2px 16px rgba(5,7,15,.95),0 0 44px rgba(255,255,255,.25);
}

/* 可点击的下滑引导 */
.scroll-hint{
  position:absolute;z-index:3;bottom:8px;left:50%;transform:translateX(-50%);
  background:none;border:0;padding:4px 14px;cursor:pointer;
  color:#c6cfe2;font-family:var(--sans);font-size:11.5px;letter-spacing:.3em;
  text-shadow:0 1px 8px rgba(5,7,15,.9);
  transition:color .3s,transform .3s;
}
.scroll-hint:hover{color:var(--gold);transform:translateX(-50%) translateY(2px)}
.scroll-hint:focus-visible{outline:2px solid var(--gold);outline-offset:4px;border-radius:8px}
.scroll-hint-inner{
  display:flex;flex-direction:column;align-items:center;gap:6px;
  @media (prefers-reduced-motion: no-preference) {
    animation:rise 1.5s .9s both;
  }
}
.scroll-hint .line{
  width:1px;height:30px;background:linear-gradient(180deg,var(--blue),transparent);
  @media (prefers-reduced-motion: no-preference) {
    animation:drip 2.2s ease-in-out infinite;
  }
}
.scroll-hint:hover .line{background:linear-gradient(180deg,var(--gold),transparent)}
@keyframes drip{0%{transform:scaleY(0);transform-origin:top}45%{transform:scaleY(1);transform-origin:top}55%{transform:scaleY(1);transform-origin:bottom}100%{transform:scaleY(0);transform-origin:bottom}}

/* ---------- 响应式（Hero 部分） ---------- */
@media(max-width:520px){
  .countdown{gap:8px}
  .cd-item{min-width:56px}
  .cd-num-box{font-size:26px}
  .cd-label{font-size:10px;letter-spacing:.18em}
  .cd-sep{font-size:15px}
  .scroll-hint{display:none}
  .cd-done{font-size:22px;letter-spacing:.1em;margin-bottom:48px}
}
</style>
