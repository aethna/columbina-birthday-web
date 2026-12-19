<template>
  <BaseModal
    :open="open"
    id="joinModal"
    labelled-by="modalTitle"
    :z-index="100"
    crest
    @close="emit('close')"
  >
    <div class="modal-mark">❋</div>
    <h3 id="modalTitle">{{ t('添加 QQ 群') }}</h3>
    <p class="sub">{{ t('新月再梦听羽生 · 哥伦比娅生日企划') }}</p>
    <div class="qq-box"><span class="qq" id="qqNum">{{ qq }}</span></div>
    <button class="btn copy-btn" id="copyBtn" type="button" @click="copyQq">{{ t(copied ? '已复制 ✓' : '复制 QQ 号') }}</button>
  </BaseModal>
</template>

<script setup>
import { ref } from 'vue'
import BaseModal from './BaseModal.vue'
import { copyToClipboard } from '../utils/format'
import { useI18n } from '../i18n'

defineProps({
  open: { type: Boolean, default: false },
})
const emit = defineEmits(['close'])

const { t } = useI18n()

/* 企划 QQ 群号 */
const qq = ref('1087063966')
const copied = ref(false)
let copyTimer = null

async function copyQq() {
  const ok = await copyToClipboard(qq.value)
  if (!ok) return
  copied.value = true
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copied.value = false }, 1500)
}
</script>

<style scoped>
.modal-mark{
  width:54px;height:54px;margin:0 auto 18px;border-radius:50%;
  display:grid;place-items:center;font-size:22px;color:var(--gold);
  background:radial-gradient(circle at 35% 30%,rgba(230,200,138,.22),rgba(74,106,168,.1));
  border:1px solid rgba(230,200,138,.3);box-shadow:0 0 26px rgba(230,200,138,.2);
}
h3{font-size:26px;letter-spacing:.12em;margin-bottom:8px}
.sub{font-size:13px;color:var(--ink-dim);letter-spacing:.14em;margin-bottom:26px}
.qq-box{
  display:flex;align-items:center;justify-content:center;gap:12px;
  margin:0 auto 20px;max-width:280px;
  border:1px dashed rgba(157,184,232,.35);border-radius:12px;
  padding:14px 18px;background:rgba(157,184,232,.06);
}
.qq-box .qq{
  font-family:var(--serif);font-size:30px;letter-spacing:.12em;color:var(--moon);
  font-variant-numeric:tabular-nums;text-shadow:0 0 22px rgba(242,244,250,.3);
}
.copy-btn{padding:11px 34px;font-size:15px;letter-spacing:.16em}
</style>
