# StepMaster AI

Chrome 扩展（Manifest V3）：在侧边栏录制网页操作，自动截图标注，并用 AI 润色为教程 Markdown；支持导出文档或生成带配音的 MP4 视频。

## 功能

- **步骤录制**：点击、输入、滚动等操作自动记录，关键步骤带红框截图
- **AI 优化**：调用 DeepSeek V4 Pro 润色步骤文案、合并冗余步骤（需自行配置 API Key）
- **导出 Markdown**：一键下载教程文档
- **生成视频**：基于步骤截图与旁白合成 MP4（默认国内 TTS：FreeTTS 晓晓，失败回退 Google TTS）

## 环境要求

- Google Chrome **114+**（需支持 Side Panel 与 WebCodecs）
- 使用 AI 优化时需 [DeepSeek API Key](https://platform.deepseek.com/)
- 生成视频时需能访问 `freetts.org`（国内配音线路）

## 安装（开发者模式）

1. 克隆或下载本仓库
2. 打开 Chrome → `chrome://extensions`
3. 开启右上角 **开发者模式**
4. 点击 **加载已解压的扩展程序**，选择项目根目录（含 `manifest.json` 的文件夹）
5. 点击工具栏图标，在侧边栏中开始使用

## 使用说明

1. 在侧边栏点击 **开始录制**，在页面上进行操作
2. 完成后点击 **停止**，在步骤列表中预览、编辑
3. 可选：在设置区填写 DeepSeek Key，使用 **AI 优化**
4. **下载 Markdown** 或 **视频** 导出成果

API Key 仅保存在浏览器本地（`chrome.storage.local`），不会上传到除 DeepSeek / TTS 服务以外的第三方。

## 项目结构

```
manifest.json      # 扩展清单
background.js      # 后台：录制状态、AI、TTS、导出
content.js         # 内容脚本：页面交互与截图
sidepanel.html/js  # 侧边栏 UI
lib/mp4-muxer.js   # MP4 封装
```

无需 Node.js 或构建步骤，加载即用。

## 权限说明

| 权限 | 用途 |
|------|------|
| `activeTab` / `scripting` / `<all_urls>` | 在当前页面录制操作与截图 |
| `sidePanel` | 侧边栏界面 |
| `storage` | 保存录制步骤与 API Key |
| `downloads` | 下载 Markdown / 视频 |
| `api.deepseek.com` | AI 文案优化 |
| `freetts.org` | 视频配音（国内线路） |

## 开源协议

[MIT License](./LICENSE)

## 作者

[imlichnihao](https://github.com/imlichnihao)

## 贡献

欢迎 Issue 与 Pull Request。
