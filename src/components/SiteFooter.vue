<template>
  <footer id="contact">
    <div class="mark">{{ t('新月再梦听羽生') }} <i>❋</i> {{ t('哥伦比娅生日企划') }}</div>
    <div class="note">{{ t('本企划为玩家自发组织的粉丝企划，与原神官方无关，不得用于任何商业用途。') }}<br>{{ t('「哥伦比娅」角色版权归米哈游所有。') }}</div>
  </footer>
</template>

<script setup>
import { useI18n } from '../i18n'

const { t } = useI18n()
</script>

<style scoped>
/* ---------- 页脚 ---------- */
footer{border-top:1px solid var(--line);padding:44px 0 56px;text-align:center}
footer .mark{font-family:var(--serif);letter-spacing:.3em;color:var(--ink-dim);font-size:14px;margin-bottom:10px}
footer .mark i{color:var(--gold);font-style:normal}
footer .note{font-size:12px;color:var(--ink-faint);letter-spacing:.1em;line-height:2}
</style>
