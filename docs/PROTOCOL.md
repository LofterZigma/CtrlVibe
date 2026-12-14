# CKP v1：CtrlVibe 键盘与电脑之间的协议

报文定义在 `crates/ckp/src/lib.rs`，驱动和模拟器共用这一份；TypeScript 镜像在 `shared/protocol.ts`。

## 传输

- 一行一条 JSON，UTF-8，以 `\n` 结尾；单条不超过 64 KB，超长直接断开。
- 字段名用 camelCase，报文类型写在 `t` 字段。
- 真实硬件：USB 走 CDC 串口，蓝牙走 BLE GATT，两者传输同样的字节流（每帧 2 字节长度头 + 63 字节帧）。
  - 蓝牙服务 `c7b1a000-3f2e-4c1a-9d52-9b6a0e4f1000`，里面两个特征值：`…a001` 写入（电脑→键盘，可任意切片），`…a002` 通知（键盘→电脑，按 MTU-3 切片）。
  - 键盘在拨杆打到蓝牙档时才广播；这条服务和 HID 键盘挂在同一个 BLE 服务器上，电脑需要已配对「9-Keyboard」。固件加服务后，Windows 可能缓存旧的服务表，需要在系统设置里删除再重新配对一次。
- 模拟器：用本机端口代替两条物理链路。

| 链路 | 模拟端口 | 何时可连 |
|---|---|---|
| USB | 127.0.0.1:47811 | 模拟器里 USB 线插着 |
| 蓝牙 | 127.0.0.1:47812 | 模拟器里蓝牙开着 |

驱动每 0.8 秒探测一次：USB 能连就用 USB（正在用蓝牙也会切过去）；USB 不在且蓝牙权限可用时连蓝牙。链路断开立即重试，所以「拔线自动切蓝牙」「断线自动重连」都由这一个循环完成。驱动每 4 秒发一次 `ping`，12 秒收不到键盘任何报文就判定断线。

## 键盘 → 电脑

| t | 字段 | 说明 |
|---|---|---|
| `hello` | proto, deviceId, model, fw, hw, link, battery{level,charging}, switchPos, configRev | 链路建立后的第一条 |
| `key` | id (0–8), down | 九个可编程键，从左上到右下 |
| `record` | down | Record 语音键 |
| `knob` | delta | 旋钮转动，正数顺时针，一格为 1 |
| `knobPress` | down | 旋钮按下 |
| `switch` | pos (0–2) | 拨杆位置 |
| `battery` | level, charging | 电量变化 |
| `ack` | seq, ok, error? | 对电脑下发报文的应答 |
| `pong` | seq | |

## 电脑 → 键盘

| t | 字段 | 说明 |
|---|---|---|
| `hello` | proto, host | 电脑名，键盘可显示在设备信息里 |
| `screen` | seq, frame | 整屏内容，见下 |
| `light` | seq, light{state, color, effect, brightness} | 灯效 |
| `config` | seq, rev, profile | 同步：写进键盘存储 |
| `ping` | seq | |
| `icon` | seq, id, w, h, data | 自定义模式标志，命令码 0x45。见下 |

### 屏幕 frame

屏幕 1.14 英寸，240×135。内容全部由电脑下发，键盘只在没有链路时自己画「未连接」，不保留旧画面。

```json
{
  "top":    { "link": "usb", "battery": 76, "charging": false, "time": "14:32" },
  "mid":    { "tool": "Claude Code", "model": "Opus", "perm": "询问", "permColor": "#fbbf24", "modelSelect": false },
  "bottom": { "rec": "recording", "recSecs": 12, "status": "idle", "message": "松开或再按一下结束" },
  "brightness": 80
}
```

`mid.logo` 控制模式名左侧的小标志：`builtin`（默认，按工具名画内置图标）、`none`（不画，名字靠左）、`custom`（用户上传的图片）。缺省按 `builtin`。

### 自定义标志（icon，0x45）

`{"t":"icon","seq":9,"id":123456,"w":24,"h":24,"data":"<base64>"}`

- 图片固定 24×24，RGB565 小端，1152 字节，base64 后 1536 字符。整条报文约 1.7 KB，走 0xE0 分片（约 33 帧）。
- `id` 是像素内容的 FNV-1a 哈希（不为 0）。`screen.mid.iconId` 引用它。键盘手里的图编号与 `iconId` 一致才显示图片，否则先画内置图标，图片到了再重画。
- 驱动只在图片变化或键盘（重新）握手后发一次，不随每帧 screen 重发。`screen.mid.icon`（base64）只给驱动自己的界面和模拟器用，发往键盘的 screen 里没有这个字段。
- 键盘解码后长度不是 1152、`w`/`h` 不是 24 或 `id` 为 0 时，应答 `ok:false`，保留旧图。

`status` 取值 `idle | processing | done | error`。绘制代码在 `shared/lcd.ts`，模拟器和驱动的预览共用。

### 灯效

`state` 六种：`idle`、`processing`、`done`、`error`、`recording`、`lowBattery`；`effect`：`solid`、`breath`、`blink`、`flow`、`off`。

驱动决定当前状态的优先级：录音中 > 处理中 > 刚完成（2 秒）/刚出错（3 秒）> 低电 > 空闲。空闲默认用拨杆当前档位的颜色。

### 配置版本

`config.rev` 每同步一次加一。键盘在 `hello` 里报自己存的版本，和驱动当前生效的版本不同时（新键盘、换了电脑），驱动自动把生效的那份写回去。用户的草稿改动只有点「同步」才会下发。

### 键盘麦克风（录音）

麦克风是键盘上的 INMP441（I2S：SD=GPIO39，SCK=GPIO40，WS=GPIO41，L/R 接地）。有两条路把音频送到电脑，驱动按下面的顺序选：

1. **USB 麦克风（主路径）**。键盘经 USB 连接时是复合设备（VID `303A` / PID `4301`，产品名 `CtrlVibe Keyboard`）：一个 CDC 串口跑 CKP，一个 USB 音频类（UAC1）麦克风，16 kHz、单声道、16 位，等时 IN 端点每毫秒一个包。电脑端用系统麦克风接口录音，驱动按设备名里含 `CtrlVibe` 找到它；录音结束、系统关闭流时键盘停止 I2S 采集。需要系统的麦克风权限（macOS 首次录音会弹窗）。
2. **CKP 音频帧（蓝牙兜底）**。蓝牙没有 USB 音频，驱动改发 `{"t":"mic","on":true}`（命令码 `0x47`），`on:false` 关闭，键盘不回 ack。打开后键盘持续发**音频帧**：命令码 `0x0A`，负载是 30 个 16 位有符号小端采样（60 字节，16 kHz 单声道），不走 JSON、不分片，帧外框和校验与其他帧相同。关闭后键盘把缓冲里剩下的采样发完；电脑没发关闭指令（崩溃、拔线）时，键盘 130 秒后自己停；链路断开也会立刻停。电脑已经通过 USB 麦克风在录音时，键盘忽略这条指令。
3. 以上都没有时，驱动用系统默认麦克风。

驱动在开始录音后 2 秒内收不到任何音频，就提示检查麦克风权限和固件版本。

## 接入真实硬件

上层逻辑只依赖「按行收发 CKP 报文」。USB 串口在 `device.rs::open_keyboard`，蓝牙在 `ble.rs`（`btleplug`），都返回一条能按字节读写的流交给 `device::start`。
