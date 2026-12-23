# ONE HAIR 顾客经营：会员卡更新操作指南

## 先了解当前状态

- Supabase 控制台入口：[https://supabase.com/dashboard/projects](https://supabase.com/dashboard/projects)
- GitHub Pages 预定稳定网址：<https://zhichao2612.github.io/hairdresser-customer-management/>（需完成下方 Pages 设置并部署成功后生效）
- 新数据库脚本：[0011_member_card_types.sql](supabase/migrations/0011_member_card_types.sql)
- 备份恢复脚本：[0010_restore_text_backup.sql](supabase/migrations/0010_restore_text_backup.sql)
- 仓库现已公开。改名和会员卡功能需完成 Pages 设置并部署成功后才会出现在此网址；不要把 GitHub 仓库链接当成应用链接。GitHub Pages 管理设置目前需要仓库管理员在网页上启用。

## 按顺序操作

### 1. 先确认备份可用

在当前可登录的应用里完成一次文字备份，并把加密备份文件和密码分别妥善保存。不要在没有可用备份的情况下继续修改数据库。

### 2. 打开 Supabase 项目

1. 打开 [Supabase Dashboard](https://supabase.com/dashboard/projects)。
2. 选择 ONE HAIR 使用的项目。
3. 从左侧进入 **SQL Editor**，打开一个新的查询窗口。

### 3. 检查并按顺序执行数据库脚本

1. 如果此前**没有**执行 `0010_restore_text_backup.sql`，先打开本仓库中的该文件，将完整 SQL 粘贴到 SQL Editor，点击 **Run**。如果已经执行过，不要重复操作。
2. 打开 `0011_member_card_types.sql`，将完整 SQL 粘贴到 SQL Editor，点击 **Run**。
3. 每次运行后确认 Supabase 显示成功；若出现错误，先停止，不要重复运行或继续下一步，把错误文字发给开发者核对。

### 4. 确认会员卡字段已经创建

在 SQL Editor 执行以下只读查询：

```sql
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'customers'
  and column_name in (
    'member_card_type',
    'member_card_amount_cents',
    'haircut_count_total',
    'haircut_count_remaining'
  )
order by column_name;
```

应看到 4 行结果。

### 5. 等待新版网页发布后再设置卡片

1. 在 GitHub 仓库进入 **Settings → Pages**。
2. 在 **Build and deployment** 的 **Source** 选择 **GitHub Actions**。
3. 进入 **Actions** 标签页，打开 **Deploy ONE HAIR顾客经营 to GitHub Pages**，对最近一次失败运行选择 **Re-run all jobs**。
4. 确认部署运行显示成功，再打开 [ONE HAIR顾客经营](https://zhichao2612.github.io/hairdresser-customer-management/)。
5. 如需连接 Supabase，在仓库 **Settings → Secrets and variables → Actions** 添加 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_ANON_KEY` 两个 Repository secrets。只能使用 publishable/anon key，绝不能放入 `service_role` 密钥。未配置时网页只显示演示数据且不可写入。
6. 在 Supabase **Authentication → URL Configuration → Redirect URLs** 添加准确地址：`https://zhichao2612.github.io/hairdresser-customer-management/`，保存后才可完成邮件验证回跳。

前端发布后，编辑会员资料即可选择：

- 1500 元 8 折、3000 元 7 折、5000 元 6 折、10000 元 5 折；
- 其他自定义金额、原价消费卡、500 送 500、剪发次卡；
- 次卡储值金额、总次数和剩余次数。

低余额线为**办卡金额的 25%（含等于）**。500 送 500 的赠送余额仍需另记充值流水；次卡次数目前需手动维护，不会自动赠送或扣次。

## 安全提醒

- 不要把 Supabase `service_role` 密钥、密码或顾客资料发到聊天或提交到 GitHub。
- GitHub 仓库为公开；代码和提交历史可被任何人查看。Supabase 顾客资料应只留在云数据库中；真实资料录入前仍需验证 RLS 与账号隔离。
- 迁移脚本只添加会员卡字段并为已有四种折扣档位补上对应金额，不会修改会员余额或账本。
- 在真实云端和手机验收前，不要把新卡型功能当作已正式上线。
