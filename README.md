<div align="center">

<img src="docs/icon.svg" width="160" alt="CtrlVibe logo" />

# CtrlVibe

AI 键盘驱动 · Tauri 2 · Rust + React

</div>

CtrlVibe 是一款带屏幕、旋钮、拨杆和灯条的 AI 快捷键盘（ESP32-S3 固件 + USB/蓝牙双链路）配套的桌面驱动。所有配置在电脑上编辑，一键同步写进键盘；语音输入、AI 工具切换、宠物桌宠全部围绕实体按键完成。

- **框架**：Tauri 2，前端 React + TypeScript（Vite），后端 Rust
- **通信**：CKP v1 二进制协议，63 字节帧，USB CDC 优先、拔线自动切蓝牙、断线重连（`crates/ckp`，说明见 [docs/PROTOCOL.md](docs/PROTOCOL.md)）

```
crates/ckp/            协议报文定义（Rust）
shared/                前端共用：协议类型、240×135 屏幕绘制、灯条动画
apps/driver/
  src-tauri/src/
    engine.rs          核心：键盘事件分发、屏幕与灯效合成、同步
    device.rs         连接管理：USB 优先、拔线切蓝牙、断线重连
    actions.rs        单键/组合键/宏/启动应用/打开网址；粘贴写入
    voice/            语音输入：录音、三种内部方式、输入法整理、提示词
    pet.rs            桌宠：按 hatch-pet 规范导入宠物图集
    flash.rs          开发者选项：把固件刷进键盘（快速/稳妥两种方式）
    config.rs ckf.rs  配置模型与 .ckf 导入导出（含旧版）
    permissions.rs    权限实时状态与系统设置跳转（Windows / macOS）
    secrets.rs        密钥存系统钥匙串
  src/                界面（按键 / 旋钮 / 拨杆 / 灯效 / 屏幕 / 语音 / 宠物）
  src/assets/logos/   20 个 AI 工具官方品牌 SVG（模式图标预设）
docs/                 协议、配置文件格式、图标
```

## 功能

### 按键与旋钮

- **九个可编程键**：单键、组合键、宏（按键/文字/等待）、启动应用、打开网址；「主键」在 Windows 是 Ctrl、macOS 是 ⌘；按住不放会持续按住
- **旋钮**：默认转动切换 AI 工具（模式），按下进入工具后转动切换模型并执行切换动作；也可改为自定义动作
- **三档拨杆**：每档有名称（权限档位）、灯色、一组动作，换档时屏幕和灯色立即更新

### 屏幕与宠物

- 240×135 屏幕内容在电脑端整屏合成后下发，断线时键盘只显示「未连接」
- **模式图标**：内置图形之外，可以从本地图片裁剪，也可以一键选用 20 个 AI 工具官方品牌图标（Claude、ChatGPT、Gemini、DeepSeek、Qwen、Kimi、Grok、Mistral、Meta、Perplexity、HuggingFace、Ollama、Copilot、Cursor、VS Code、Codex、Windsurf、Zed、JetBrains、VSCodium）。图标自动缩放，保证外圈 25% 区域 ≥90% 透明，同步后直接显示在键盘屏幕的模式页
- **桌宠**：按 ChatGPT / Codex 官方 hatch-pet 规范导入自定义宠物（8 列 × 11 行图集，idle / running / waving / jumping 等状态），驱动端裁帧转 RGB565 后写入键盘 SPIFFS，宠物在键盘屏幕上常驻播放；宠物设置在「屏幕」页

### 灯效

空闲、处理中、完成、错误、录音中、低电，每种状态可设颜色和效果。

### 语音输入

Record 键两种用法都支持：按一下开始、再按一下结束；或按住说话、松手结束。

- **直出**：Gemini / OpenAI 兼容音频接口，一次请求直接产出整理后的文字
- **转写后整理**：OpenAI 兼容 `/audio/transcriptions` 转写，再用云整理模型润色
- **本机离线**：whisper.cpp 转写，不联网；模型缺失时在语音设置里一键下载（ggml tiny / base，hf-mirror.com 优先、huggingface.co 备源，带进度条，自动填充模型路径）
- **免费输入法**：用微信或豆包输入法说出文字，选中后按快捷键或 Record 键，整理后替换原文
- 整理失败或未登录时写入原始转写，不会什么都不写；提示词摘自 SpeakMore（MIT），覆盖删语气词、改口、成条、补标点分段

### 同步模型

- 改动存本地草稿，「同步」才写入键盘，底部常驻未同步条数，退出时提示
- 后台持有连接，「编辑配置」时界面接管（按键只用来定位部件，不执行），退出编辑归还
- 图标带 FNV-1a 哈希缓存键，内容变化时键盘端自动重传

### 开发者选项

在驱动里直接把本地编译的固件刷进键盘：快速模式一次 esptool 写完（几十秒），稳妥模式按 64 KB 分块、每块独立校验重试，能扛住 USB 复位。刷写期间驱动自动让出串口。

### 其他

- 五项权限每 2 秒刷新，点击跳转系统设置，未授权时对应按钮置灰说明
- 导出 .ckf 配置文件（不含密钥），导入支持当前格式和旧版（[docs/CKF.md](docs/CKF.md)）
- 密钥存系统钥匙串，不落盘
- 关窗口缩到托盘/菜单栏；开机自启（Windows 启动项 / macOS LaunchAgent）
- 中英文界面

## 运行

需要 Node 20+、Rust（stable）。Windows 上需要 WebView2（Win10/11 自带）。

```bash
npm install
npm run dev:driver   # 开发模式
npm test            # Rust 单元测试
npm run typecheck   # 前端类型检查
```

打包：

```bash
npm run build:driver   # Windows：target/release/bundle/nsis/CtrlVibe_0.4.0_x64-setup.exe
```

macOS 上同样的命令生成 `.app` 和 `.dmg`。上架分发要签名公证：在 `apps/driver/src-tauri/tauri.conf.json` 的 `bundle.macOS.signingIdentity` 填开发者证书，并按 Tauri 文档设置 `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` 环境变量。

Windows 上也可以直接双击仓库根目录的 `start.bat`：已编译就直接运行，没编译就自动装依赖并构建。

## 键盘固件

固件源码在 `9-Keyboard/9-Keyboard-firmware`（ESP32-S3，PlatformIO/Arduino + LVGL）。日常升级不必手动刷：把编译产物放在本地，用驱动的「开发者选项」页刷入即可。

## 致谢

- 语音整理提示词摘自 [SpeakMore](https://github.com/zephyr4123/speakmore)（MIT License, Copyright (c) 2026 Zephyr Huang），见 `apps/driver/src-tauri/src/voice/prompts.rs`
- 预设 AI 图标来自各品牌官方 SVG（[svgl.app](https://svgl.app) 与 Simple Icons 收录版本）
