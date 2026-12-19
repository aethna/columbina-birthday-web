<template>
  <section>
    <div class="wrap">
      <div class="eyebrow reveal">Schedule</div>
      <h2 class="reveal">{{ t('企划时间线') }}</h2>
      <div class="timeline">
        <div
          v-for="item in TIMELINE"
          :key="item.date"
          class="tl-item reveal"
          :class="{ done: item.done }"
        >
          <div class="tl-date">{{ t(item.date) }}</div>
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
    done: true,
  },
  {
    date: '2026 · 冬',
    title: '创作进行时',
    desc: '企划内容创作中，欢迎提出宝贵建议',
    done: false,
  },
  {
    date: '2027 · 1月14日',
    title: '新月再梦听羽生',
    desc: '全部产出正式公开。生日快乐！哥伦比娅！',
    done: false,
  },
]
</script>

<style scoped>
/* ---------- 时间线 ---------- */
.timeline{position:relative;max-width:640px}
.timeline::before{content:"";position:absolute;left:7px;top:8px;bottom:8px;width:1px;background:linear-gradient(180deg,var(--blue-deep),var(--gold),transparent)}
.tl-item{position:relative;padding:0 0 42px 44px}
.tl-item:last-child{padding-bottom:0}
.tl-item::before{
  content:"";position:absolute;left:0;top:7px;width:15px;height:15px;border-radius:50%;
  background:var(--bg);border:1px solid var(--blue);box-shadow:0 0 16px rgba(157,184,232,.5);
}
.tl-item.done::before{border-color:var(--gold);box-shadow:0 0 16px rgba(230,200,138,.5)}
.tl-date{font-size:12px;letter-spacing:.28em;color:var(--gold);margin-bottom:6px}
.tl-item h3{font-size:20px;letter-spacing:.06em;margin-bottom:6px}
.tl-item p{font-size:14px;color:var(--ink-dim);max-width:480px}
</style>
