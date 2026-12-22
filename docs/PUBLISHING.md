# GitHub 首次发布指南

这份指南写给第一次用 GitHub 的人。当前仓库目录是：

`/Users/anbianluban/Desktop/dsh/long-task-checkpoint`

## 发布前检查

```bash
cd /Users/anbianluban/Desktop/dsh/long-task-checkpoint
npm test
git status --short
```

确认测试通过，并且没有把个人对话、`.dsh` 数据根、凭据、`.env` 或截图里的隐私信息放进仓库。

## 1. 设置 Git 身份（只需要做一次）

```bash
git config --global user.name "你的 GitHub 用户名或展示名"
git config --global user.email "你的 GitHub 邮箱"
```

邮箱可以用 GitHub 提供的 noreply 地址（Settings → Emails 中可以看到）。

## 2. 在 GitHub 创建空仓库

1. 登录 GitHub，点右上角 **+ → New repository**。
2. Repository name 填 `dsh-long-task-checkpoint`。
3. 选择 **Public**。
4. **不要勾选** Add a README、Add .gitignore、Choose a license（本目录已经有这些文件，避免首次推送冲突）。
5. 点 Create repository。

## 3. 第一次提交

本目录已经初始化了 `main` 分支并暂存文件；你只需要提交：

```bash
cd /Users/anbianluban/Desktop/dsh/long-task-checkpoint
git status
git commit -m "chore: initial public release v0.1.0"
```

如果 `git status` 显示没有暂存文件，先运行 `git add -A`。

## 4. 连接 GitHub 并推送

把下面命令里的 `你的GitHub用户名` 换成实际用户名：

```bash
git remote add origin https://github.com/你的GitHub用户名/dsh-long-task-checkpoint.git
git branch -M main
git push -u origin main
```

如果提示 remote 已经存在，用 `git remote -v` 查看；地址错了用：

```bash
git remote set-url origin https://github.com/你的GitHub用户名/dsh-long-task-checkpoint.git
```

### 登录方式（重点）

GitHub 不再接受账号密码直接推代码。看到要密码时，不要输入登录密码：

- 最简单：使用 **GitHub Desktop** 登录 GitHub，选择 Add Existing Repository 打开这个目录，然后 Publish repository。
- 或使用 Personal Access Token：GitHub → Settings → Developer settings → Personal access tokens。创建 fine-grained token，只给目标仓库 Contents 读写权限，把它当密码输入。不要把 token 写进文件或发给别人。

## 5. 发布 v0.1.0 Release

推送成功后：

```bash
git tag -a v0.1.0 -m "v0.1.0"
git push origin v0.1.0
```

然后打开 GitHub 仓库右侧的 **Releases → Draft a new release**，选择 tag `v0.1.0`，标题填 `v0.1.0 — 初始公开版`，正文可复制 `CHANGELOG.md` 的 0.1.0 内容，最后点 **Publish release**。

## 6. 在 DSH 中验证安装

在 DSH 的插件页面选择从 GitHub 安装，来源填：

```
github:你的GitHub用户名/dsh-long-task-checkpoint
```

或按插件页面提示粘贴仓库 HTTPS 地址。安装前确认 DSH 版本兼容；本仓库不需要安装第三方运行时 npm 包。

## 7. 以后更新

```bash
git add -A
git commit -m "fix: 描述这次修改"
git push
```

发新版本时再建一个新的 tag，例如 `v0.1.1`，并在 Releases 页面发布。

## 8. 常见问题

- `fatal: not a git repository`：确认你在 `long-task-checkpoint` 目录内。
- `src refspec main does not match any`：先 `git add -A` 并 `git commit`，再推送。
- `Authentication failed`：改用 GitHub Desktop 或 Personal Access Token，不要用账号密码。
- `Updates were rejected`：GitHub 创建仓库时不要初始化 README；已经初始化的话可以删除该空仓库重建，或先 `git pull --rebase origin main`。
- 不想用命令行：GitHub Desktop 可以完成提交、推送和创建 Release；网页也能创建 Release。

## 本仓库当前说明

- `package.json` 仍保留 `@local/long-task-checkpoint` 这一个名字，是为了不破坏本机 profile 的 link 安装；不影响直接通过 GitHub 发布源码。以后若要在 npm 公开发布，再把包名改为正式名称，并同步修改 `client.js` 的 ModuleLoader id 和 profile 安装项。
- 当前是 v0.1.0 实验性版本；它会在未登记副作用时拒绝工具调用，并在结果不明时冻结任务，需要用户确认。
