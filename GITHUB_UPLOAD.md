# GitHub 仓库信息

## 建议仓库名

`cangxu-bilibili`

## 仓库简介（About / Description）

藏序是一款本地运行的 B 站收藏整理助手：扫码读取真实收藏，支持任意收藏夹切换、拖拽与快捷键分类、AI 本地建议、5 秒横竖屏自适应预览及暂存后批量写回，Cookie 仅保存在本机。

## Topics（6 个）

- `bilibili`
- `favorites`
- `bookmark-manager`
- `nodejs`
- `vanilla-javascript`
- `local-first`

## 上传步骤

1. 在 GitHub 新建仓库，建议命名为 `cangxu-bilibili`。
2. 将上面的简介复制到仓库的 **Description**，并添加上述 6 个 **Topics**。
3. 解压 GitHub 源码包，把 `cangxu-bilibili` 文件夹**里面的全部内容**上传到仓库根目录。
4. 确认 `README.md`、`docs/screenshots/`、`index.html`、`server.js` 等文件位于根目录，不要多套一层文件夹。
5. 检查上传内容中没有 `data/`、`runtime/`、`session.json`、Cookie 或封面缓存。
6. 上传完成后，仓库首页会自动展示 README 和真实界面预览图。

## Git 命令行方式

```bash
git init
git add .
git commit -m "feat: initial release of Cangxu Bilibili organizer"
git branch -M main
git remote add origin https://github.com/zouhao2004/cangxu-bilibili.git
git push -u origin main
```

## 本地启动说明

GitHub 源码版需要 Node.js 18 或更高版本，双击 `start.bat` 或运行 `npm start`。无需执行 `npm install`。

项目作者统一使用 `zouhao2004`。
