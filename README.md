# 数学_四则运算

在浏览器中离线练习加、减、乘、除，练习进度和成绩保存在本机。

## 工程部署

- **电脑离线使用**　下载仓库根目录的 `index.html`，双击即可开始练习。这个文件也可单独分发。[离线网页](index.html)
- **手机或平板访问**　让设备与电脑连接同一 Wi-Fi，在电脑的工程根目录运行 `python3 serve.py`，用设备的浏览器打开终端显示的局域网地址。使用期间保持终端运行，按 Ctrl+C 停止服务。
- **GitHub Pages**　在仓库的「Settings → Pages」中将 Source 设为「GitHub Actions」。推送到默认分支后，从 `github-pages` 部署环境打开站点。[GitHub 工作流](.github/workflows/pages.yml)
- **GitLab Pages**　在项目中启用 Pages，并配置支持 Docker 镜像的 Linux x64 Runner。推送到默认分支后，从「Deploy → Pages」打开站点。自管实例需 GitLab 17.10 或以上版本。[GitLab 流水线](.gitlab-ci.yml)
- **从源码构建**　准备 Node.js 22.18 或以上版本、npm 和系统 `tar`，在工程根目录运行 `npm run build`。构建会同步根目录的 `index.html`，并生成可单独分发的 `dist/index.html` 和 `dist/math_arithmetic.html`。[构建与发布指南](docs/BUILD.md)

## 基本使用

1. 首次打开使用「标准」难度，每组 20 道整数题。点选答案栏，用实体键盘作答，或点「数字键盘」输入。
2. 做完各页后点「检查答案」批改整组，漏答按错题计。订正后再次检查，可以对照首次和最新成绩。
3. 点「换一组」开始新题，本组作答和成绩清空，累计积分结转。要更换难度，在「设置 → 出题规则 → 难度模式」选择新档位，点「保存并换一组」。

页头的「帮助」支持离线搜索。分数填写、积分计算和进度恢复等详细用法见[功能文档索引](docs/features/README.md)。

## 许可证

本项目自研代码采用 [Apache License 2.0](LICENSE)。第三方代码、派生文件、字体、模型、SDK 和素材保留其原有版权和许可。具体适用范围、来源与分发说明见[第三方许可声明](THIRD_PARTY_NOTICES.md)。
