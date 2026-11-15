# CKP v1：CtrlVibe 键盘与电脑之间的协议

报文定义在 `crates/ckp/src/lib.rs`，驱动和模拟器共用这一份；TypeScript 镜像在 `shared/protocol.ts`。

## 传输

- 一行一条 JSON，UTF-8，以 `\n` 结尾；单条不超过 64 KB，超长直接断开。
- 字段名用 camelCase，报文类型写在 `t` 字段。
- 真实硬件：USB 走 HID 厂商自定义报告，蓝牙走 BLE GATT 特征值，两者都把同样的字节流切片传输。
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

`status` 取值 `idle | processing | done | error`。绘制代码在 `shared/lcd.ts`，模拟器和驱动的预览共用。

### 灯效

`state` 六种：`idle`、`processing`、`done`、`error`、`recording`、`lowBattery`；`effect`：`solid`、`breath`、`blink`、`flow`、`off`。

驱动决定当前状态的优先级：录音中 > 处理中 > 刚完成（2 秒）/刚出错（3 秒）> 低电 > 空闲。空闲默认用拨杆当前档位的颜色。

### 配置版本

`config.rev` 每同步一次加一。键盘在 `hello` 里报自己存的版本，和驱动当前生效的版本不同时（新键盘、换了电脑），驱动自动把生效的那份写回去。用户的草稿改动只有点「同步」才会下发。

## 接入真实硬件

上层逻辑只依赖「按行收发 CKP 报文」。在 `apps/driver/src-tauri/src/device.rs` 里把 `connect()` 换成 HID / BLE 的实现（例如 `hidapi`、`btleplug`），返回一个能按字节读写的流即可。
