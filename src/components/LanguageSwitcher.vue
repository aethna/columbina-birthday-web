<template>
  <div class="language-switcher" role="group" aria-label="Language">
    <span aria-hidden="true">✦</span>
    <button
      type="button"
      data-lang="zh"
      :class="{ active: locale === 'zh' }"
      @click="setLocale('zh')"
    >中文</button>
    <i></i>
    <button
      type="button"
      data-lang="en"
      :class="{ active: locale === 'en' }"
      @click="setLocale('en')"
    >EN</button>
  </div>
</template>

<script setup>
import { useI18n } from '../i18n'

const { locale, setLocale } = useI18n()
</script>
