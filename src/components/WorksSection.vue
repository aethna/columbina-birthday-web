<template>
  <section id="works">
    <div class="wrap">
      <div class="eyebrow reveal">Works</div>
      <h2 class="reveal">{{ t('企划内容') }}</h2>
      <p class="lead reveal">{{ t('以下产出将于生日当天（1月14日）一同公开。') }}</p>
      <div class="works">
        <article
          v-for="w in WORKS"
          :key="w.key"
          class="work reveal"
          @pointermove="onSpotMove"
        >
          <div class="icon" aria-hidden="true">
            <!-- 手书：羽笔与新月轨迹 -->
            <svg v-if="w.key === 'anim'" viewBox="0 0 24 24" fill="none">
              <path d="M20.2 3.8c-4.3.5-8.5 2.8-11.2 6.5l-2.6 3.6-2.2 5.9 5.9-2.2 3.6-2.6c3.7-2.7 6-6.9 6.5-11.2Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
              <path d="M9.4 14.6 15.5 8.5M12.5 11.5l3.3.4" stroke="var(--gold)" stroke-width="1.35" stroke-linecap="round" />
            </svg>
            <!-- 音乐：银月竖琴与音律星点 -->
            <svg v-else-if="w.key === 'music'" viewBox="0 0 24 24" fill="none">
              <path d="M6.5 19.5h10.5M7.5 19.5V5.8c0-1.1 1.2-1.8 2.2-1.3 3.4 1.8 6.8 1.5 8.3-.3-.4 5.8-2.3 11.1-5.8 15.3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M10.5 7.4v12.1M13.5 7.8v9.8" stroke="var(--gold)" stroke-width="1.25" stroke-linecap="round" opacity=".85" />
            </svg>
            <!-- MMD：舞台胶片框与月华星芒 -->
            <svg v-else-if="w.key === 'mmd'" viewBox="0 0 24 24" fill="none">
              <rect x="3.5" y="5" width="17" height="14" rx="2.8" stroke="currentColor" stroke-width="1.45" />
              <path d="M7.2 5v14M16.8 5v14" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 2.2" opacity=".7" />
              <path d="m12 8.7 1.05 2.25L15.3 12l-2.25 1.05L12 15.3l-1.05-2.25L8.7 12l2.25-1.05L12 8.7Z" stroke="var(--gold)" stroke-width="1.35" stroke-linejoin="round" />
            </svg>
            <!-- 其他：三月交辉星环 -->
            <svg v-else viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="7.8" stroke="currentColor" stroke-width="1.25" stroke-dasharray="2.4 2.4" opacity=".75" />
              <path d="M14.6 7.4a5.2 5.2 0 1 0 0 9.2 4.3 4.3 0 1 1 0-9.2Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
              <path d="M16.6 9.5v5M14.1 12h5" stroke="var(--gold)" stroke-width="1.4" stroke-linecap="round" />
            </svg>
          </div>
          <h3>{{ t(w.title) }}</h3>
          <p class="desc">{{ t(w.desc) }}</p>
          <span class="tag"><i class="dot" aria-hidden="true"></i>{{ t(w.status) }}</span>
        </article>
      </div>
    </div>
  </section>
</template>

<script setup>
import { useI18n } from '../i18n'

const { t } = useI18n()

const WORKS = [
  {
    key: 'anim',
    title: '手书',
    desc: '以逐帧笔触，描摹月光与羽翼的梦境',
    status: '筹备中',
  },
  {
    key: 'music',
    title: '音乐',
    desc: '夜色里的摇篮曲与献给少女的咏叹',
    status: '筹备中',
  },
  {
    key: 'mmd',
    title: 'MMD',
    desc: '光影流转间，与她在霜月下共舞',
    status: '筹备中',
  },
  {
    key: 'other',
    title: '其他',
    desc: '插画、混剪、原琴与万千心意汇聚',
    status: '筹备中',
  },
]

function onSpotMove(e) {
  const el = e.currentTarget
  if (!el) return
  const r = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(1)}px`)
  el.style.setProperty('--my', `${(e.clientY - r.top).toFixed(1)}px`)
}
</script>

<style scoped>
/* ---------- 产出 ---------- */
.works{display:grid;grid-template-columns:repeat(4,1fr);gap:22px}
.work{
  --mx:50%;--my:0%;
  position:relative;border:1px solid var(--line);border-radius:16px;padding:30px 26px 26px;
  display:flex;flex-direction:column;align-items:flex-start;
  background:
    radial-gradient(240px circle at var(--mx) var(--my), rgba(230,200,138,.11), transparent 72%),
    linear-gradient(170deg,rgba(22,30,56,.54),rgba(9,13,26,.76));
  box-shadow:0 14px 36px rgba(3,5,12,.32);
  transition:transform .45s cubic-bezier(.2,.6,.2,1),border-color .45s,box-shadow .45s;
  overflow:hidden;
}
.work::after{
  content:"";position:absolute;top:0;left:22px;right:22px;height:1px;
  background:linear-gradient(90deg,transparent,rgba(230,200,138,.45),transparent);
  opacity:0;transition:opacity .45s;
}
.work:hover{
  transform:translateY(-6px);
  border-color:rgba(230,200,138,.42);
  box-shadow:0 20px 46px rgba(3,5,12,.48),0 0 28px rgba(157,184,232,.1);
}
.work:hover::after{opacity:1}
.work .icon{
  width:52px;height:52px;border-radius:14px;display:grid;place-items:center;
  color:var(--moon);
  background:
    radial-gradient(circle at 30% 25%,rgba(230,200,138,.18),transparent 65%),
    linear-gradient(145deg,rgba(157,184,232,.18),rgba(20,30,58,.45));
  border:1px solid rgba(194,211,246,.24);margin-bottom:20px;
  box-shadow:0 8px 24px rgba(5,8,18,.4),inset 0 0 16px rgba(157,184,232,.1);
  transition:transform .45s,border-color .45s;
}
.work:hover .icon{transform:scale(1.06);border-color:rgba(230,200,138,.45)}
.work .icon svg{width:25px;height:25px}
.work h3{font-size:21px;letter-spacing:.08em;margin-bottom:8px;color:var(--moon)}
.work .desc{font-size:13.5px;color:var(--ink-dim);line-height:1.75;margin-bottom:20px;flex:1}
.work .tag{
  display:inline-flex;align-items:center;gap:7px;
  font-size:11px;letter-spacing:.2em;color:var(--gold);
  border:1px solid rgba(230,200,138,.3);border-radius:99px;padding:4px 12px;
  background:rgba(230,200,138,.05);
}
.work .tag .dot{
  width:5px;height:5px;border-radius:50%;background:var(--gold);
  box-shadow:0 0 8px var(--gold);
}

/* ---------- 响应式（Works 部分） ---------- */
@media(max-width:1024px){
  .works{grid-template-columns:repeat(2,1fr)}
}
@media(max-width:860px) and (orientation:portrait){
  .works{grid-template-columns:1fr}
}
</style>
