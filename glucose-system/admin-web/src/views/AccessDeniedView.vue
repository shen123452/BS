<template>
  <div class="panel permission-state">
    <h2 class="section-title">此页面仅限管理员使用</h2>
    <p class="muted">当前账号可以查看已绑定患者、血糖分析、预警和问答记录。如需管理账号或知识库，请联系管理员。</p>
    <router-link to="/dashboard" class="back-link">返回工作台</router-link>
  </div>
</template>
<style scoped>
.permission-state { max-width: 720px; padding: 28px 32px; }
.permission-state p { margin: 12px 0 20px; line-height: 1.75; }
.back-link { font-weight: 500; text-decoration: none; }
.back-link:hover { text-decoration: underline; }
</style>
