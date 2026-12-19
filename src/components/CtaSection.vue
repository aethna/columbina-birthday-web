<template>
  <section id="join">
    <div class="wrap">
      <div class="cta reveal">
        <div class="eyebrow" style="justify-content:center">Join</div>
        <h2>{{ t('愿你也沐浴着月光') }}</h2>
        <p>{{ t('如果你也喜欢这位月之少女，欢迎加入这场企划——无论是投稿、赞助、留下祝福，还是仅仅在生日那天说一声「生日快乐」，都是月光的一部分。') }}</p>
        <div class="cta-actions">
          <button class="btn" id="signupBtn" @click="$emit('signup')">{{ t('我要参与') }} <span class="arr">→</span></button>
          <!-- 前往会场：暂时不开放进入（要放回时删掉这三行注释即可）
          <a class="btn" id="venueBtn" href="https://columbina520.com/venue/index.html" @click.prevent="$emit('venue')">{{ t('前往会场') }} <span class="arr">→</span></a>
          -->
          <button class="btn ghost cta-ghost" id="joinBtn" @click="$emit('join')">{{ t('添加q群') }} <span class="arr">→</span></button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { useI18n } from '../i18n'

defineEmits(['join', 'signup', 'venue'])
const { t } = useI18n()
</script>

<style scoped>
/* ---------- 参与 ---------- */
.cta{
  text-align:center;border:1px solid var(--line);border-radius:18px;padding:64px 32px;
  background:
    radial-gradient(ellipse at 50% 0%,rgba(157,184,232,.12),transparent 60%),
    linear-gradient(170deg,rgba(22,30,56,.5),rgba(9,13,26,.75));
  position:relative;overflow:hidden;
}
.cta::before{
  content:"☾";position:absolute;top:-30px;right:26px;font-size:120px;color:rgba(242,244,250,.05);
  font-family:var(--serif);
}
.cta h2{margin-bottom:14px}
.cta p{color:var(--ink-dim);max-width:520px;margin:0 auto 34px;font-size:15px}
.cta-actions{display:flex;flex-direction:column;align-items:center;gap:16px}
.cta-ghost{font-size:15px;padding:13px 36px}
@media(max-width:860px) and (orientation:portrait){
  .cta-actions .btn{width:100%;max-width:300px}
}
</style>
