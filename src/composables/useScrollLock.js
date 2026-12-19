import { ref, computed } from 'vue'

/**
 * 响应式滚动锁定控制器（引用计数）。
 * 解决多个模态框或横屏提示叠加打开/关闭/卸载时互相覆盖 document.body.style.overflow 的问题。
 */
const locks = ref(new Set())
let savedOverflow = ''

function syncBodyOverflow() {
  if (typeof document === 'undefined') return
  if (locks.value.size > 0) {
    if (document.body.style.overflow !== 'hidden') {
      savedOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
  } else {
    document.body.style.overflow = savedOverflow
    savedOverflow = ''
  }
}

let seq = 0

export function createScrollLock() {
  const token = `lock_${++seq}`

  function lock() {
    if (!locks.value.has(token)) {
      locks.value.add(token)
      syncBodyOverflow()
    }
  }

  function unlock() {
    if (locks.value.has(token)) {
      locks.value.delete(token)
      syncBodyOverflow()
    }
  }

  function setLocked(active) {
    if (active) lock()
    else unlock()
  }

  return {
    lock,
    unlock,
    setLocked,
    isAnyLocked: computed(() => locks.value.size > 0),
  }
}
