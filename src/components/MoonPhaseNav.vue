<template>
  <nav class="moon-nav" :class="{ visible: scrolled }" :aria-label="t('页面章节导航')">
    <button
      v-for="item in SECTIONS"
      :key="item.id"
      type="button"
      class="nav-dot"
      :class="{ active: activeId === item.id }"
      :aria-label="t(item.label)"
      :aria-current="activeId === item.id ? 'true' : undefined"
      @click="jump(item.id)"
    >
      <span class="tip">{{ t(item.label) }}</span>
      <span class="glyph" aria-hidden="true"></span>
    </button>

    <Transition name="fade-up">
      <button
        v-if="showTop"
        type="button"
        class="top-btn"
        :aria-label="t('回到顶部')"
        :title="t('回到顶部')"
        @click="jump('top')"
      >↑</button>
    </Transition>
  </nav>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from '../i18n'

const { t } = useI18n()

const SECTIONS = [
  { id: 'top', label: '首屏' },
  { id: 'about', label: '企划介绍' },
  { id: 'works', label: '企划内容' },
  { id: 'game', label: '梦境游廊' },
  { id: 'venue-preview', label: '月下会场' },
  { id: 'schedule', label: '企划时间线' },
  { id: 'join', label: '参与企划' },
]

const activeId = ref('top')
const scrolled = ref(false)
const showTop = ref(false)
let raf = null

function updateFromScroll() {
  raf = null
  const y = window.scrollY || document.documentElement.scrollTop || 0
  scrolled.value = y > 120
  showTop.value = y > window.innerHeight * 0.85

  const probe = y + window.innerHeight * 0.36
  let current = 'top'
  for (const s of SECTIONS) {
    const el = document.getElementById(s.id)
    if (el && el.offsetTop <= probe) current = s.id
  }
  activeId.value = current
}

function onScroll() {
  if (!raf) raf = requestAnimationFrame(updateFromScroll)
}

function jump(id) {
  if (id === 'top') {
    window.scrollTo({ top: 0, behavior: 'smooth' })
    return
  }
  const el = document.getElementById(id)
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

onMounted(() => {
  updateFromScroll()
  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onScroll, { passive: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll)
  window.removeEventListener('resize', onScroll)
  if (raf) cancelAnimationFrame(raf)
})
</script>

<style scoped>
.moon-nav{
  position:fixed;right:22px;top:50%;transform:translateY(-50%);
  z-index:80;display:flex;flex-direction:column;align-items:center;gap:6px;
  padding:10px 6px;border-radius:999px;
  border:1px solid rgba(194,211,246,.18);
  background:rgba(8,12,26,.46);
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
  opacity:.45;transition:opacity .35s,border-color .35s,background .35s;
}
.moon-nav.visible,.moon-nav:hover,.moon-nav:focus-within{
  opacity:1;border-color:rgba(194,211,246,.3);background:rgba(10,16,34,.72);
}
.nav-dot{
  position:relative;width:26px;height:26px;padding:0;border:0;background:none;
  display:grid;place-items:center;cursor:pointer;
}
.nav-dot .glyph{
  width:6px;height:6px;border-radius:50%;
  background:rgba(194,211,246,.38);
  transition:transform .3s,background .3s,box-shadow .3s;
}
.nav-dot:hover .glyph{background:rgba(242,244,250,.85);transform:scale(1.25)}
.nav-dot.active .glyph{
  width:8px;height:8px;
  background:var(--gold);
  box-shadow:0 0 10px rgba(230,200,138,.85);
}
.nav-dot:focus-visible{outline:2px solid var(--gold);outline-offset:1px;border-radius:50%}

.nav-dot .tip{
  position:absolute;right:34px;top:50%;transform:translateY(-50%) translateX(6px);
  white-space:nowrap;pointer-events:none;
  padding:4px 10px;border-radius:8px;
  font-size:11.5px;letter-spacing:.1em;color:var(--moon);
  background:rgba(12,18,38,.92);border:1px solid rgba(194,211,246,.26);
  box-shadow:0 6px 18px rgba(0,0,0,.35);
  opacity:0;transition:opacity .22s,transform .22s;
}
.nav-dot:hover .tip,.nav-dot:focus-visible .tip{
  opacity:1;transform:translateY(-50%) translateX(0);
}

.top-btn{
  margin-top:4px;width:26px;height:26px;border-radius:50%;cursor:pointer;
  border:1px solid rgba(230,200,138,.4);
  background:rgba(230,200,138,.12);color:var(--gold);
  font-size:12px;line-height:1;display:grid;place-items:center;
  transition:background .25s,transform .25s;
}
.top-btn:hover{background:rgba(230,200,138,.26);transform:translateY(-2px)}
.top-btn:focus-visible{outline:2px solid var(--gold);outline-offset:1px}

.fade-up-enter-active,.fade-up-leave-active{transition:opacity .25s,transform .25s}
.fade-up-enter-from,.fade-up-leave-to{opacity:0;transform:translateY(6px)}

@media(max-width:960px){
  .moon-nav{display:none}
}
</style>
