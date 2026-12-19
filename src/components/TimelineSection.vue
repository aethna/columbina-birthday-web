<template>
  <section id="schedule">
    <div class="wrap">
      <div class="eyebrow reveal">Schedule</div>
      <h2 class="reveal">{{ t('企划时间线') }}</h2>
      <div class="timeline">
        <div
          v-for="item in TIMELINE"
          :key="item.date"
          class="tl-item reveal"
          :class="item.state"
        >
          <div class="tl-head">
            <span class="tl-date">{{ t(item.date) }}</span>
            <span class="tl-badge" :class="item.state">{{ t(item.badge) }}</span>
          </div>
          <h3>{{ t(item.title) }}</h3>
          <p>{{ t(item.desc) }}</p>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { useI18n } from '../i18n'

const { t } = useI18n()

const TIMELINE = [
  {
    date: '2026 · 秋',
    title: '企划筹备',
    desc: '确定企划方向，搭建宣传小站，公开征集参与。',
    state: 'done',
    badge: '已完成',
  },
  {
    date: '2026 · 冬',
    title: '创作进行时',
    desc: '企划内容创作中，欢迎提出宝贵建议',
    state: 'active',
    badge: '进行中',
  },
  {
    date: '2027 · 1月14日',
    title: '新月再梦听羽生',
    desc: '全部产出正式公开。生日快乐！哥伦比娅！',
    state: 'upcoming',
    badge: '即将到来',
  },
]
</script>

<style scoped>
/* ---------- 时间线 ---------- */
.timeline{position:relative;max-width:660px}
.timeline::before{
  content:"";position:absolute;left:7px;top:8px;bottom:8px;width:1px;
  background:linear-gradient(180deg,var(--gold) 0%,var(--gold) 46%,var(--blue-deep) 78%,transparent 100%);
}
.tl-item{position:relative;padding:0 0 44px 44px}
.tl-item:last-child{padding-bottom:0}
.tl-item::before{
  content:"";position:absolute;left:0;top:7px;width:15px;height:15px;border-radius:50%;
  background:var(--bg);border:1px solid var(--blue);box-shadow:0 0 16px rgba(157,184,232,.45);
  transition:border-color .3s,box-shadow .3s;
}
.tl-item.done::before{
  border-color:var(--gold);
  background:radial-gradient(circle,rgba(230,200,138,.45) 0%,var(--bg) 72%);
  box-shadow:0 0 14px rgba(230,200,138,.45);
}
.tl-item.active::before{
  border-color:var(--gold);
  background:var(--gold);
  box-shadow:0 0 18px rgba(230,200,138,.85);
}
/* 当前阶段（2026 · 冬）呼吸脉冲金环 */
.tl-item.active::after{
  content:"";position:absolute;left:-5px;top:2px;width:25px;height:25px;border-radius:50%;
  border:1px solid rgba(230,200,138,.65);
  pointer-events:none;
  @media (prefers-reduced-motion: no-preference) {
    animation:tl-pulse 2.4s cubic-bezier(.2,.6,.2,1) infinite;
  }
}
@keyframes tl-pulse{
  0%{transform:scale(.75);opacity:.9}
  75%,100%{transform:scale(1.55);opacity:0}
}
.tl-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px}
.tl-date{font-size:12px;letter-spacing:.28em;color:var(--gold)}
.tl-badge{
  font-size:10.5px;letter-spacing:.14em;padding:2px 10px;border-radius:99px;
  border:1px solid rgba(157,184,232,.25);color:var(--ink-dim);background:rgba(157,184,232,.06);
}
.tl-badge.done{border-color:rgba(230,200,138,.3);color:rgba(230,200,138,.85);background:rgba(230,200,138,.06)}
.tl-badge.active{
  border-color:rgba(230,200,138,.65);color:var(--bg);
  background:linear-gradient(135deg,var(--gold),#f0d9a8);
  font-weight:500;box-shadow:0 0 16px rgba(230,200,138,.32);
}
.tl-item h3{font-size:20px;letter-spacing:.06em;margin-bottom:6px}
.tl-item.active h3{color:#fff;text-shadow:0 0 22px rgba(230,200,138,.22)}
.tl-item p{font-size:14px;color:var(--ink-dim);max-width:480px}
</style>
