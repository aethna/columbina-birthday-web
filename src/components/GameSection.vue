<template>
  <section id="game">
    <div class="wrap">
      <div class="play reveal">
        <div class="play-main">
          <div class="eyebrow">Play</div>
          <h2>{{ t('与哥伦比娅一起玩游戏') }}</h2>
          <p>{{ t('「梦境游廊」已经开启——陪她穿过云隙、踏过月岩，或在月色里落下一枚棋子。') }}</p>
          <div class="chips">
            <span
              v-for="g in GAMES"
              :key="g.name"
              :class="{ ranked: g.ranked }"
              :title="g.ranked ? t('含 QQ 积分排行榜') : undefined"
            >
              <i v-if="g.ranked" class="rank-star" aria-hidden="true">✦</i>
              {{ t(g.name) }}
            </span>
          </div>
          <a class="btn play-btn" href="./game/index.html" @click.prevent="$emit('play')">
            {{ t('与哥伦比娅一起玩游戏') }} <span class="arr">↗</span>
          </a>
        </div>
        <div class="play-art" aria-hidden="true">
          <span class="ring"></span>
          <span class="ring ring-2"></span>
          <span class="moon"></span>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { useI18n } from '../i18n'

/* 点击交给 App 做登录门禁：未登录先去登录页，登录了再跳游戏页 */
defineEmits(['play'])

const { t } = useI18n()

/* 同步线上全部 7 款梦境游廊小游戏（前 5 款已接入服务端权威 QQ 排行榜） */
const GAMES = [
  { name: '云隙轻歌', ranked: true },
  { name: '无尽巡游', ranked: true },
  { name: '月下消消乐', ranked: true },
  { name: '月亮棋', ranked: true },
  { name: '星月五子棋', ranked: true },
  { name: '提瓦特战力党', ranked: false },
  { name: '娅娅猫向前冲', ranked: false },
]
</script>

<style scoped>
/* ---------- 玩游戏 ---------- */
.play{
  position:relative;overflow:hidden;
  border:1px solid var(--line);border-radius:18px;
  padding:56px 44px;
  display:grid;grid-template-columns:1.4fr .6fr;gap:44px;align-items:center;
  background:
    radial-gradient(ellipse at 10% 0%,rgba(157,184,232,.14),transparent 58%),
    linear-gradient(170deg,rgba(22,30,56,.55),rgba(9,13,26,.78));
}
.play::before{
  content:"☾";position:absolute;top:-36px;right:22px;font-size:132px;
  color:rgba(242,244,250,.05);font-family:var(--serif);pointer-events:none;
}
.play h2{margin-bottom:14px}
.play p{color:var(--ink-dim);font-size:15px;max-width:560px}
.chips{display:flex;flex-wrap:wrap;gap:10px;margin:22px 0 30px}
.chips span{
  display:inline-flex;align-items:center;gap:6px;
  font-size:12px;letter-spacing:.14em;color:var(--blue);
  border:1px solid var(--line);border-radius:99px;padding:5px 14px;
  background:rgba(157,184,232,.06);
  transition:border-color .3s,color .3s,background .3s;
}
.chips span.ranked{
  border-color:rgba(230,200,138,.26);
  background:linear-gradient(135deg,rgba(157,184,232,.08),rgba(230,200,138,.06));
}
.chips span:hover{border-color:rgba(230,200,138,.48);color:var(--moon)}
.rank-star{font-style:normal;color:var(--gold);font-size:10px;opacity:.9}
.play-btn{padding:15px 40px;letter-spacing:.16em}
.play-btn:hover:not(:disabled) .arr{transform:translate(4px,-2px)}
/* 装饰月轮 */
.play-art{position:relative;justify-self:center;width:100%;max-width:200px;aspect-ratio:1/1;display:grid;place-items:center}
.play-art .ring{
  position:absolute;inset:0;border:1px solid rgba(157,184,232,.22);border-radius:50%;
  @media (prefers-reduced-motion: no-preference) {
    animation:spin 22s linear infinite;
  }
}
.play-art .ring-2{
  inset:26px;border-style:dashed;
  @media (prefers-reduced-motion: no-preference) {
    animation-duration:32s;animation-direction:reverse;
  }
}
.play-art .moon{
  width:88px;height:88px;border-radius:50%;
  background:radial-gradient(circle at 34% 30%,#fdfefe,#cdd9f2 62%,#8fa6d4);
  box-shadow:0 0 60px rgba(157,184,232,.45),0 0 120px rgba(157,184,232,.2);
}
@keyframes spin{to{transform:rotate(360deg)}}

/* ---------- 响应式（Play 部分） ---------- */
@media(max-width:860px) and (orientation:portrait){
  .play{grid-template-columns:1fr;padding:40px 26px;gap:26px}
  .play-art{display:none}
  .play-btn{padding:14px 28px;font-size:15px}
}
</style>
