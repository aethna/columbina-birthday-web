<template>
  <Teleport to="body">
    <div
      class="modal"
      :class="{ open }"
      :id="id || undefined"
      :style="zIndex ? { zIndex } : undefined"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="labelledBy || undefined"
      :aria-hidden="!open"
      @click.self="onBackdrop"
    >
      <div
        ref="cardRef"
        class="modal-card"
        :class="[cardClass, { wide, crest }]"
        tabindex="-1"
      >
        <button
          v-if="closable"
          type="button"
          class="modal-close"
          :aria-label="t('关闭')"
          @click="emit('close')"
        >✕</button>
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { createScrollLock } from '../composables/useScrollLock'
import { useI18n } from '../i18n'

const props = defineProps({
  open: { type: Boolean, default: false },
  id: { type: String, default: '' },
  labelledBy: { type: String, default: '' },
  wide: { type: Boolean, default: false },
  crest: { type: Boolean, default: false },
  closable: { type: Boolean, default: true },
  closeOnBackdrop: { type: Boolean, default: true },
  closeOnEsc: { type: Boolean, default: true },
  zIndex: { type: Number, default: 120 },
  cardClass: { type: String, default: '' },
})

const emit = defineEmits(['close'])
const { t } = useI18n()
const { setLocked, unlock } = createScrollLock()

const cardRef = ref(null)
let lastActiveEl = null

function onBackdrop() {
  if (props.closeOnBackdrop) emit('close')
}

function getFocusable() {
  if (!cardRef.value) return []
  return Array.from(
    cardRef.value.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  )
}

function onKeydown(e) {
  if (!props.open) return
  if (e.key === 'Escape' && props.closeOnEsc) {
    e.stopPropagation()
    emit('close')
    return
  }
  if (e.key === 'Tab' && cardRef.value) {
    const nodes = getFocusable()
    if (!nodes.length) {
      e.preventDefault()
      cardRef.value.focus()
      return
    }
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }
}

watch(
  () => props.open,
  async (isOpen) => {
    setLocked(isOpen)
    if (isOpen) {
      lastActiveEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
      await nextTick()
      const nodes = getFocusable()
      const target = nodes.find((el) => !el.classList.contains('modal-close')) || nodes[0] || cardRef.value
      if (target && target.focus) target.focus({ preventScroll: true })
    } else if (lastActiveEl && lastActiveEl.focus) {
      lastActiveEl.focus({ preventScroll: true })
      lastActiveEl = null
    }
  },
  { immediate: true }
)

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  unlock()
})
</script>

<style scoped>
.modal {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(4, 6, 13, .7);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  opacity: 0;
  visibility: hidden;
  overflow: auto;
  transition: opacity .38s cubic-bezier(.2, .6, .2, 1), visibility .38s;
}
.modal.open {
  opacity: 1;
  visibility: visible;
}
.modal-card {
  position: relative;
  width: 100%;
  max-width: 520px;
  max-height: 88vh;
  overflow: auto;
  outline: none;
  border: 1px solid rgba(230, 200, 138, .28);
  border-radius: 18px;
  padding: 40px 34px 30px;
  text-align: center;
  background:
    radial-gradient(ellipse at 50% -10%, rgba(157, 184, 232, .16), transparent 55%),
    linear-gradient(170deg, rgba(24, 33, 62, .94), rgba(8, 12, 26, .97));
  box-shadow: 0 24px 80px rgba(0, 0, 0, .55), 0 0 0 1px rgba(157, 184, 232, .06);
  transform: translateY(20px) scale(.97);
  transition: transform .38s cubic-bezier(.2, .6, .2, 1);
}
.modal.open .modal-card {
  transform: none;
}
.modal-card.wide {
  max-width: 760px;
  text-align: left;
}
.modal-card.crest {
  max-width: 420px;
  padding: 46px 40px 38px;
  overflow: hidden;
}
.modal-card.crest::before {
  content: "☾";
  position: absolute;
  top: -34px;
  right: 18px;
  font-size: 110px;
  color: rgba(242, 244, 250, .05);
  font-family: var(--serif);
  pointer-events: none;
}
.modal-close {
  position: absolute;
  top: 14px;
  right: 16px;
  background: none;
  border: none;
  color: var(--ink-faint);
  font-size: 20px;
  cursor: pointer;
  line-height: 1;
  padding: 6px;
  transition: color .3s, transform .3s;
}
.modal-close:hover {
  color: var(--gold);
  transform: rotate(90deg);
}
</style>
