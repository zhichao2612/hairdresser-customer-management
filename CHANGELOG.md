# 更新记录

## Unreleased
- 初始化 React + TypeScript + Vite 响应式 PWA、虚构顾客演示工作台和语音消费预览。
- 添加 Supabase 登录/顾客数据访问基础、PostgreSQL RLS/账本事务迁移及 IndexedDB 顾客缓存与待核对幂等请求。
- 添加项目需求、路线图、数据库、备份、测试和 AI 开发规范文档。
- 修复临时代理域名访问时 Vite preview/dev 的 Host 白名单拦截；本地生产预览已返回 HTTP 200。
- 为新预览端口 4173 代理主机补充 Vite dev/preview 白名单，修正预览链接被拦截的问题。
- 注册和重发 Supabase 邮箱确认邮件时显式回跳当前应用地址，避免默认跳转 localhost；注册页支持重发验证邮件，并补充 Redirect URLs 设置说明。
- 增加顾客档案资料编辑，支持姓名、微信信息、手机号、折扣、偏好和备注；明确不允许通过档案编辑改余额。
- 目前只通过本地自动测试/浏览器预览；尚未连接 Supabase 或真机验收，不可录入真实顾客资料。
