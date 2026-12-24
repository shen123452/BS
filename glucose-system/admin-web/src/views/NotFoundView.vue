<template>
  <div class="panel not-found-state">
    <h2 class="section-title">未找到对应页面</h2>
    <p class="muted">您访问的地址不存在或已调整，请通过左侧导航重新进入对应业务模块。</p>
    <router-link to="/dashboard" class="back-link">返回工作台</router-link>
  </div>
</template>
<style scoped>
.not-found-state { max-width: 720px; padding: 28px 32px; }
.not-found-state p { margin: 12px 0 20px; line-height: 1.75; }
.back-link { font-weight: 500; text-decoration: none; }
.back-link:hover { text-decoration: underline; }
</style>
