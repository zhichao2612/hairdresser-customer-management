# 志超专属顾客经营管理系统

面向个人发型师的手机优先顾客管理 PWA。第一阶段目标是安全地维护顾客、服务、会员流水、回访和预约；真实顾客数据不进入 GitHub。PWA 使用自带 Service Worker 缓存应用文件，不调用第三方字体或 AI 服务。

## 当前状态

项目正在开发中。当前代码提供 PWA 基础、顾客工作台界面、语音文本解析预览、Supabase 数据库迁移和安全流水 RPC。**在配置自己的 Supabase 项目并完成验收之前，不要录入真实顾客资料，也不要把当前版本当作正式生产系统。** 尚未完成的功能见 [ROADMAP.md](ROADMAP.md)。

## 本地预览

需要 Node.js 20.19+ 或 22.12+。

```sh
npm install
cp .env.example .env.local
npm run dev
```

`.env.local` 暂时留空时会进入只读演示模式，只含虚构资料。启动后打开终端显示的本地地址。可用 iPhone Safari 访问同一局域网地址进行响应式预览；安装到主屏幕和离线缓存需使用 HTTPS 部署环境。

## 连接自己的 Supabase

1. 在 Supabase 创建项目，选择免费计划，不启用付费升级。
2. 在 SQL Editor 执行 `supabase/migrations/0001_initial_schema.sql`。
3. 从项目设置取得 Project URL 和 anon/publishable key，写入 `.env.local` 的 `VITE_SUPABASE_URL` 与 `VITE_SUPABASE_ANON_KEY`。
4. 重启开发服务器并注册个人账号。不要把 `.env.local`、服务密钥或顾客资料提交到 GitHub。

当前项目尚未连接 Supabase；数据库迁移写入前，请先确认目标项目为空或已有数据已备份。云端 RLS、交易和离线缓存功能必须在目标项目验收后才可录入真实顾客资料。Supabase 免费额度及服务条款可能变化；项目不会自动开通付费服务。

### 本地测试预览

```sh
npm run test
npm run build
```

没有 Supabase 配置时应用只显示虚构资料的只读演示模式。当前公开给本次会话的临时预览链接不是长期部署地址。

## 常用命令

```sh
npm run dev       # 本地开发
npm run test      # 单元测试
npm run build     # 类型检查与生产构建
npm run preview   # 预览生产构建
```

## 隐私和安全

- 应用只使用 Supabase anon key；数据库 RLS 限制用户只能访问自己的记录。
- 余额流水只允许调用数据库事务函数写入；重复请求使用幂等键，余额不足拒绝扣款。
- GitHub 仓库只保存代码、文档和虚构测试数据。
- 目前云端账号、离线写入同步、媒体存储、备份恢复和正式部署仍未验收。
