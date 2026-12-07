# xiaozhi-esp32-mesh-avatar

基于 [78/xiaozhi-esp32](https://github.com/78/xiaozhi-esp32)（v2.6.0 / ESP-IDF `release/v6.1`）与 [shinshin86/mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio) 结合改造的 **Mesh Avatar（`.mavatar`）动态角色固件**，通过离线烘焙透明动画序列帧 + LVGL 原生 `assets` 分区播放，在 ESP32-S3 上流畅驱动 2D 网格虚拟形象。

## 效果演示

<p align="center">
  <img src="docs/mesh-avatar-demo.gif" alt="ESP32-S3-BOX Mesh Avatar 效果演示" width="480" />
</p>

> 模拟展示 ESP32-S3-BOX（320×240）上的完整交互状态循环：待命 → 聆听 → 思考（音频未到先闭嘴）→ 说话口型同步 → 开心 / 俏皮情绪切换。

## 当前适配硬件

目前**仅适配并实测以下一款机型**：

| 项目 | 规格 |
| --- | --- |
| 开发板 | **Espressif ESP32-S3-BOX**（`CONFIG_BOARD_TYPE_ESP32_S3_BOX=y`，`SKU=esp-box`） |
| 芯片 / 内存 | ESP32-S3，16MB Flash，8MB Octal PSRAM |
| 屏幕 | 320×240 ILI9342C LCD |
| 音频 | ES8311 + ES7210（双工，默认音量 **50%**，离线语音唤醒“你好小智”） |
| 资源分区 | 8MB `assets` 分区（约 4.5MB 包含 11 组透明动画 GIF + WakeNet 唤醒模型） |

## 相对上游的主要改动

1. **状态与口型同步**（[`main/application.h`](main/application.h)、[`main/application.cc`](main/application.cc)）：
   - `listening` 状态切换为聆听动画；
   - `speaking` 状态先显示思考动画（闭嘴），待真正收到 TTS 音频帧后再切换为说话口型动画；
   - 播放期间屏蔽 `llm` 表情覆写，音频播放完毕（`MAIN_EVENT_PLAYBACK_DRAINED`）后自动切回对应情绪或 `neutral`。
2. **默认音量调整为 50%**（[`main/audio/audio_codec.h`](main/audio/audio_codec.h)、[`main/audio/audio_codec.cc`](main/audio/audio_codec.cc)）：
   - 首次启动默认输出音量为 `50%`（仍支持通过语音/MCP 动态调节并持久化到 NVS）。
3. **预设配置**（[`sdkconfig.defaults.mavatar`](sdkconfig.defaults.mavatar)）：
   - 针对 ESP32-S3-BOX 开启中文、`AFE` 离线唤醒（`wn9_nihaoxiaozhi_tts`）与自定义 `assets` 分区自动合入唤醒模型。
   - 默认不开启设备端 AEC（保持 `kListeningModeAutoStop`），避免单扬声器回采导致说话中断。
4. **两段完全解耦的素材工具链**（[`tools/mesh-avatar/`](tools/mesh-avatar/)）。

## 架构说明（两段解耦）

整个流程拆分为两个相互独立的阶段，你可以按需单独使用任意一段：

```text
阶段 1（离线转换，与 ESP32 无关）            阶段 2（ESP32 打包与烧录，与 .mavatar 无关）
┌──────────────────────────────┐            ┌──────────────────────────────────────┐
│  你的 .mavatar 角色文件       │            │  任意来源的透明 *.gif 动画目录          │
│  + mesh-avatar-studio + Chrome│ ──*.gif──▶ │  pack_mavatar_assets.py → assets.bin │
│  bake_mavatar.mjs + ffmpeg   │            │  build_and_flash.sh → ESP32-S3-BOX   │
└──────────────────────────────┘            └──────────────────────────────────────┘
```

> **隐私与模型说明**：本仓库**不包含**任何 `.mavatar` 模型文件或烘焙产物（`assets_out/` 与 `*.mavatar` 已加入 `.gitignore`），请使用你自己的 `.mavatar` 模型或任意透明 GIF 动画素材。

---

## 快速开始

### 阶段 1：将 `.mavatar` 离线转换为透明 GIF（独立步骤）

如果你已有符合命名的 11 个透明 GIF 文件，可以**直接跳过阶段 1**，进入阶段 2。

前置依赖：
- Node.js 18+
- `ffmpeg`、`unzip`
- 本机已安装 Google Chrome / Chromium
- 本地 [Mesh Avatar Studio](https://github.com/shinshin86/mesh-avatar-studio) 目录（可通过 `npx create-mesh-avatar-studio` 初始化，含已安装的 `vite`、`playwright` 与 `@mesh-avatar` 运行时，用于制作/导出 `.mavatar` 并驱动离线渲染）

```bash
node tools/mesh-avatar/bake_mavatar.mjs \
  --input /path/to/your_avatar.mavatar \
  --studio /path/to/mesh-avatar-studio \
  --out ./assets_out/gif
```

常用可选参数：
- `--width 184 --height 240`：输出尺寸（默认适配 ESP32-S3-BOX 320×240 屏幕居中展示）
- `--fps 10 --colors 255`：帧率与调色板颜色数（`sierra2_4a` 抖动，保留透明通道）
- `--gamma 1.52 --lift 18`：针对 ILI9342C 屏幕偏暗特性的 RGBA 提亮补偿
- `--chrome /path/to/chrome`：手动指定浏览器路径（默认自动探测）
- `--only neutral,speaking`：仅重烤指定片段

输出 11 个无缝循环透明 GIF：
`neutral.gif`、`listening.gif`、`speaking.gif`、`happy.gif`、`sad.gif`、`angry.gif`、`surprised.gif`、`thinking.gif`、`winking.gif`、`shy.gif`、`sleepy.gif`。

---

### 阶段 2：将 GIF 目录打包为 ESP32 `assets.bin` 并编译烧录（独立步骤）

前置依赖：
- [ESP-IDF `release/v6.1`](https://github.com/espressif/esp-idf/tree/release/v6.1)（含 `esp32s3` 工具链、`cmake`、`ninja`）
- Python 3

#### 2.1 打包 GIF 目录为 `mavatar_assets.bin`

```bash
python3 tools/mesh-avatar/pack_mavatar_assets.py \
  --gif-dir ./assets_out/gif \
  --output ./assets_out/mavatar_assets.bin
```

打包脚本会自动生成 `index.json`（将小智 25 种情绪/状态映射到上述 11 个 GIF，同文件零重复占用）并调用仓库内置的 `scripts/spiffs_assets/spiffs_assets_gen.py` 生成资源镜像。

#### 2.2 编译并烧录到 ESP32-S3-BOX

```bash
# 仅编译
IDF_PATH=~/esp/esp-idf ./tools/mesh-avatar/build_and_flash.sh

# 编译并烧录（指定串口）
IDF_PATH=~/esp/esp-idf ./tools/mesh-avatar/build_and_flash.sh --flash --port /dev/cu.usbmodemXXXX
```

编译阶段 `xiaozhi-esp32` 的 CMake 会自动将 WakeNet 语音唤醒模型合并进 `build/configured_assets.bin` 并随固件一并烧录至 `assets` 分区。

---

## 致谢与关联项目

- 上游固件：[78/xiaozhi-esp32](https://github.com/78/xiaozhi-esp32)
- 2D 网格虚拟形象制作与运行时：[shinshin86/mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio)（[在线体验 / 说明页](https://shinshin86.github.io/mesh-avatar-studio/)）
- 原版小智文档请参阅 [中文文档](README_zh.md) / [日本語](README_ja.md) / [`docs/`](docs/)。
