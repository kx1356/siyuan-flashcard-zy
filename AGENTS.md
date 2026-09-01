# AGENTS.md

闪卡小助手（ZY）开发与发布约定。

## 源码结构（v15.0.0 起）

- `index.js` 是**构建产物**：由 `src/` 模块经 `node build.js` 打包生成，**禁止直接修改 index.js**
- 源码模块（CommonJS，可单独阅读）：
  - `src/main.js` —— 入口：生命周期、Alt+F 拦截、清理（类定义，其余模块方法挂原型）
  - `src/common.js` —— 公共常量与工具（isMobile、路径常量、并发上限等）
  - `src/data.js` —— 数据层：拉卡、标签统计、并发、SQL 转义
  - `src/review.js` —— 复习面板：三形态界面、渲染、评分、卡片管理、统计
  - `src/settings.js` —— 设置与编辑器面包屑按钮
  - `src/ui.js` —— 悬浮球、筛选面板、Dock 栏
- 改代码流程：改 `src/` 下对应模块 → `node build.js` → `node --check index.js` 验证 → src/ 与 index.js 一起提交
- `package.zip` 仍只需打包 index.js（构建产物）；src/ 与 build.js 留在仓库即可，不进 zip

## 版本号规则
- 功能新增 / 大改动：主版本号 +1（如 7.0.1 → 8.0.0）
- 小改动 / 修复：次版本号或补丁号 +1

## 每次更新必须写版本历史
- 任何版本改动，都要在 `README.md` 的「## 版本历史」区顶部追加一条记录（版本号 + 变更说明，参照已有条目格式）
- 若改动同时调整了 `AGENTS.md` 约定，一并提交推送

## 版本改动后：默认不自动发布

- **每次版本改动，只做到「提交并推送」为止，不要自动创建 tag / Release / 上传 package.zip**
- 是否发布到集市（打 tag + 发 Release），**必须等用户明确指示**后再执行
- 若用户要求发布，才走下方「发布到集市流程」

## 发布到集市流程（省 token 模式，仅在用户明确要求时执行）

发布动作一次性做完，中间不反复确认、不打印冗长输出：

1. 改代码（改 `src/` 后执行 `node build.js` 重新生成 index.js）并验证语法（`node --check index.js`）
2. 更新 `plugin.json` 版本号
3. 提交并推送（`git add` + `git commit` + `git push origin master`）
4. 重建 `package.zip`（只含：plugin.json、README.md、icon.png、preview.png、index.js、index.css、LICENSE；排除 .bak 备份文件）
5. 校验 zip 内 plugin.json 版本号（单行简写输出）
6. 打 tag（版本号）并推送
7. 创建 Release（版本号 tag）并上传 package.zip（用 `curl.exe`，PowerShell 的 `Invoke-RestMethod` 上传到 uploads.github.com 会失败）
8. 确认 Latest Release

## 发布后：不要轮询 CI

- 发布完成后**不要** `Start-Sleep` + 反复查询 PR 检查状态
- 直接告知用户："过约 20 分钟自己刷新 PR 看结果"
- 若确需查询：只取最新评论 `body` 前 200 字符判断 `passed` / `failed`，**绝不**打印 `bazaar-check-meta` 全文

## 备注
- 仓库：kx1356/siyuan-flashcard-zy
- GitHub API token 需带 `repo` 权限（用于创建 Release / 上传资产）

## Shell 与脚本

- **禁止使用 PowerShell**（含 `pwsh` / `*.ps1`）；执行环境用普通 **CMD**
- 脚本优先用 **Python / Node.js**（打包、发布、批量改文件等），避免 PowerShell 写入破坏 UTF-8 中文
