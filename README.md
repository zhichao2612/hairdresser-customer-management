# ONE HAIR顾客经营

面向个人发型师的手机优先顾客管理 PWA。第一阶段目标是安全地维护顾客、服务、会员流水、回访和预约；真实顾客数据不进入 GitHub。PWA 使用自带 Service Worker 缓存应用文件，不调用第三方字体或 AI 服务。

## 当前状态

项目正在开发中。当前代码提供可安装 PWA、顾客工作台、服务记录、文字助手、会员折扣/消费确认、待邀约和预约记录。**应用新数据库迁移并完成个人 Supabase 与 iPhone 验收之前，不要录入真实顾客资料，也不要把当前版本当作正式生产系统。** 尚未完成的功能见 [ROADMAP.md](ROADMAP.md)。

会员卡字段迁移和上线前操作步骤见 [SUPABASE_MEMBER_CARDS_GUIDE.md](SUPABASE_MEMBER_CARDS_GUIDE.md)。GitHub Pages 预定网址为 `https://zhichao2612.github.io/hairdresser-customer-management/`；需先在仓库 Settings → Pages 将 Build and deployment source 设为 GitHub Actions。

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
3. 依次执行 `0002_service_record_amounts.sql`、`0003_transaction_discount_updates.sql`、`0004_appointment_arrival_tracking.sql`，分别启用服务金额、消费时折扣原子更新和预约到店记录。
4. 从项目设置取得 Project URL 和 anon/publishable key，写入 `.env.local` 的 `VITE_SUPABASE_URL` 与 `VITE_SUPABASE_ANON_KEY`。
5. 文字备份功能另需在前述迁移及 0008 后执行 `0009_text_backup_export.sql`；空账号恢复代码需要后续执行 `0010_restore_text_backup.sql`。它们不清空数据；恢复仅支持空账号且尚未在真实云端验收，详细限制见 [BACKUP.md](BACKUP.md)。
6. 按顺序执行 `0011_member_card_types.sql`、`0012_member_card_opened_date.sql` 和 `0013_opening_balance.sql`，启用会员卡资料、办卡日期和老会员余额转入。转入余额不计作充值，不能用于修改已有顾客的余额。
7. 部署工作流需要 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_ANON_KEY`。在 GitHub 仓库 **Settings → Secrets and variables → Actions** 添加同名 Repository secrets；仅使用 Supabase publishable/anon key，绝不能放入 `service_role` 密钥。未配置时网站保持只读演示模式。
8. 在 Supabase Authentication → URL Configuration 的 Redirect URLs 中添加 `https://zhichao2612.github.io/hairdresser-customer-management/`。注册/重发验证邮件会回跳到这个项目路径；只允许该确切受控网址。
9. 重启本地应用并注册个人账号。不要把 `.env.local`、服务密钥或顾客资料提交到 GitHub。

在 iPhone 上用 Safari 打开 HTTPS 应用网址，点“分享”→“添加到主屏幕”即可安装为 PWA；不需要 App Store。当前临时预览网址可能变化，不适合作为长期安装地址。

项目 URL 和 public key 只保存在本机被 Git 忽略的 `.env.local`。用户报告已在 Supabase 执行 0001–0004 数据库迁移，但当前运行环境无法通过 DNS 验证云端 API；云端 RLS、交易和离线缓存功能仍需验收后才能录入真实顾客资料。Supabase 免费额度及服务条款可能变化；项目不会自动开通付费服务。

若验证邮件跳转到 `localhost`，不要继续使用旧邮件链接；当前应用内点“重新发送验证邮件”。如果 Supabase 提示 redirect URL 不允许，先把浏览器当前应用的 HTTPS 地址加入上述 Redirect URLs。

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
