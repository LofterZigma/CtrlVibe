# .ckf 配置文件

## 当前格式（v4）

JSON，导出时生成：

```json
{
  "format": "ctrlvibe-ckf",
  "version": 4,
  "exportedAt": "2026-11-15T14:32:00+08:00",
  "app": "CtrlVibe 0.4.0",
  "config": { "version": 4, "modes": [ … ], "knob": { … }, "lights": { … }, "screen": { … } },
  "voice": { "source": "internal", "method": "hybrid", … },
  "polish": { "enabled": true, "vendor": "DeepSeek", "baseUrl": "…", "model": "…" }
}
```

- 每个模式有 `logo`（`builtin` / `none` / `custom`，缺省 `builtin`）和 `icon`（24×24 RGB565 小端的 base64，`logo` 为 `custom` 时使用，缺省空）。旧文件没有这两个字段，导入后按内置标志处理。
- 不含任何密钥。导入后需要重新填写模型密钥、重新登录云整理。
- `config` 导入后进入草稿，点「同步」后生效；`voice`、`polish` 属于软件设置，导入后立即生效。
- 导出再导入后配置逐项相同（有单元测试 `ckf::tests::export_import_round_trip_keeps_behavior`）。
- 文件里有「启动应用」「打开网址」动作时，导入前会逐条列出让用户确认。

## 旧版格式（需要确认）

需求文档要求「能导入旧版 .ckf 文件」，但没有附旧版文件或格式说明。目前按两种最可能的样子做了兼容，拿到真实旧文件后需要按实际格式调整 `apps/driver/src-tauri/src/ckf.rs` 里的 `legacy_json` 和 `legacy_ini`。

### v3（JSON）

```json
{
  "version": 3,
  "profiles": [{
    "name": "Claude Code",
    "keys": [
      { "label": "允许", "type": "key", "value": "1" },
      { "label": "命令", "type": "combo", "value": "Ctrl+Shift+P" },
      { "label": "清空", "type": "macro", "value": "text /clear; delay 50; enter" },
      { "label": "终端", "type": "app", "value": "wt.exe", "args": ["-d", "."] },
      { "label": "文档", "type": "url", "value": "https://example.com" }
    ],
    "models": ["Opus", "Sonnet"],
    "switch": [{ "name": "只读", "color": "#38bdf8" }]
  }],
  "lights": { "brightness": 70 },
  "screen": { "brightness": 80 }
}
```

### v1/v2（INI 文本）

```ini
[general]
version=2
brightness=55

[profile.Cursor]
key1=combo:ctrl+enter|接受
key2=app:C:\Tools\code.exe  --new-window|编辑器
key9=url:https://docs.cursor.com|文档
switch3=全自动,#ff0000
models=Auto, GPT-5
```

动作类型：`key`、`combo`、`macro`、`text`、`app`、`url`。认不出的按键留空，并在导入预览里说明是哪一个。旧版没有的设置（灯效、旋钮、语音走向）使用默认值。
