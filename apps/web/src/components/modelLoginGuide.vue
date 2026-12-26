<template>
  <div class="modelLoginGuide">
    <span>请先在「设置 → 文本模型」添加您的对话模型 Key，在「媒体模型」中填入 MiniMax-H3 Key 即可生图与出片（免充值）。</span>
    <el-button type="primary" size="small" @click.stop="openLogin">前往配置</el-button>
  </div>
</template>

<script setup lang="ts">
import { inject } from "vue";

const emit = defineEmits<{ login: [] }>();
const openSettingsPanel = inject<(id: string) => void>("openSettingsPanel");

function openLogin() {
  emit("login");
  openSettingsPanel?.("languageModel");
}
</script>

<style lang="scss" scoped>
.modelLoginGuide {
  display: grid;
  justify-items: center;
  gap: 12px;
  padding: 16px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
  white-space: normal;
}
</style>
