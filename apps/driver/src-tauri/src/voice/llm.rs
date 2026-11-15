//! 调用用户自己的模型服务：转写（OpenAI 兼容 /audio/transcriptions）、整理（OpenAI 兼容 /chat/completions）、
//! 直出（Gemini generateContent 或 OpenAI 兼容的音频输入）。

use super::prompts::{clean_output, polish_input, NATIVE_PROMPT, POLISH_PROMPT, TASK_REMINDER};
use anyhow::{anyhow, bail, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::time::Duration;

fn client(timeout_secs: u64) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| anyhow!("网络组件初始化失败：{e}"))
}

fn join(base: &str, path: &str) -> String {
    format!("{}/{}", base.trim().trim_end_matches('/'), path.trim_start_matches('/'))
}

fn check_base(base: &str) -> Result<()> {
    let b = base.trim().to_lowercase();
    if !(b.starts_with("https://") || b.starts_with("http://127.0.0.1") || b.starts_with("http://localhost")) {
        bail!("服务地址必须是 https://（本机服务可以用 http://localhost）");
    }
    Ok(())
}

/// 把对方的报错整理成一句话，不把整段响应体抛给用户
async fn read_json(resp: reqwest::Response, who: &str) -> Result<Value> {
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| body.get("message").and_then(Value::as_str))
            .unwrap_or("")
            .chars()
            .take(120)
            .collect::<String>();
        let hint = match status.as_u16() {
            401 | 403 => "密钥无效或没有权限",
            404 => "地址或模型名不对",
            429 => "请求太频繁或额度不足",
            _ => "服务返回错误",
        };
        bail!("{who}：{hint}（HTTP {}）{}", status.as_u16(), if msg.is_empty() { String::new() } else { format!("：{msg}") });
    }
    if body.is_null() {
        bail!("{who}：返回的不是 JSON");
    }
    Ok(body)
}

fn net_err(who: &str, e: reqwest::Error) -> anyhow::Error {
    if e.is_timeout() {
        anyhow!("{who}：请求超时")
    } else if e.is_connect() {
        anyhow!("{who}：连不上服务，检查网络或地址")
    } else {
        anyhow!("{who}：网络错误 {e}")
    }
}

/// 转写：返回原文
pub async fn transcribe(base: &str, key: &str, model: &str, language: &str, wav: Vec<u8>) -> Result<String> {
    check_base(base)?;
    let part = reqwest::multipart::Part::bytes(wav).file_name("audio.wav").mime_str("audio/wav")?;
    let mut form = reqwest::multipart::Form::new().part("file", part).text("model", model.to_string());
    if !language.trim().is_empty() {
        form = form.text("language", language.trim().to_string());
    }
    let resp = client(60)?
        .post(join(base, "audio/transcriptions"))
        .bearer_auth(key)
        .multipart(form)
        .send()
        .await
        .map_err(|e| net_err("转写", e))?;
    let body = read_json(resp, "转写").await?;
    body.get("text")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .ok_or_else(|| anyhow!("转写：返回里没有 text 字段"))
}

async fn chat(base: &str, key: &str, body: Value, who: &str, timeout: u64) -> Result<String> {
    check_base(base)?;
    let resp = client(timeout)?
        .post(join(base, "chat/completions"))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .map_err(|e| net_err(who, e))?;
    let v = read_json(resp, who).await?;
    let choice = v.pointer("/choices/0").ok_or_else(|| anyhow!("{who}：返回里没有结果"))?;
    if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
        if reason != "stop" && reason != "length" {
            bail!("{who}：模型没有正常结束（{reason}）");
        }
    }
    let content = choice.pointer("/message/content");
    let text = match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join(""),
        _ => bail!("{who}：返回里没有文字"),
    };
    Ok(text)
}

/// 整理：原文 → 成品
pub async fn polish(base: &str, key: &str, model: &str, transcript: &str) -> Result<String> {
    let body = json!({
        "model": model,
        "temperature": 0.2,
        "stream": false,
        "messages": [
            { "role": "system", "content": POLISH_PROMPT },
            { "role": "user", "content": polish_input(transcript) }
        ]
    });
    let out = chat(base, key, body, "云整理", 45).await?;
    let out = clean_output(&out);
    // 原文明明有字，整理后却短得离谱，多半是被截断了
    if !transcript.trim().is_empty() && out.chars().count() * 5 < transcript.trim().chars().count().min(200) {
        bail!("云整理：结果比原文短太多，可能被截断");
    }
    Ok(out)
}

/// 验证账号：发一个最小请求
pub async fn verify_polish(base: &str, key: &str, model: &str) -> Result<()> {
    let body = json!({
        "model": model,
        "max_tokens": 1,
        "stream": false,
        "messages": [{ "role": "user", "content": "你好" }]
    });
    chat(base, key, body, "验证账号", 20).await.map(|_| ())
}

/// 直出：OpenAI 兼容的音频输入
pub async fn native_openai(base: &str, key: &str, model: &str, wav: &[u8]) -> Result<String> {
    let audio = base64::engine::general_purpose::STANDARD.encode(wav);
    let body = json!({
        "model": model,
        "modalities": ["text"],
        "stream": false,
        "messages": [
            { "role": "system", "content": NATIVE_PROMPT },
            { "role": "user", "content": [
                { "type": "input_audio", "input_audio": { "data": audio, "format": "wav" } },
                { "type": "text", "text": TASK_REMINDER }
            ]}
        ]
    });
    Ok(clean_output(&chat(base, key, body, "音频模型", 90).await?))
}

/// 直出：Gemini
pub async fn native_gemini(base: &str, key: &str, model: &str, wav: &[u8]) -> Result<String> {
    check_base(base)?;
    let audio = base64::engine::general_purpose::STANDARD.encode(wav);
    let body = json!({
        "systemInstruction": { "parts": [{ "text": NATIVE_PROMPT }] },
        "contents": [{ "role": "user", "parts": [
            { "inline_data": { "mime_type": "audio/wav", "data": audio } },
            { "text": TASK_REMINDER }
        ]}],
        "generationConfig": { "temperature": 0.2, "thinkingConfig": { "thinkingBudget": 0 } }
    });
    let url = join(base, &format!("v1beta/models/{}:generateContent", model.trim()));
    let resp = client(90)?
        .post(url)
        .header("x-goog-api-key", key)
        .json(&body)
        .send()
        .await
        .map_err(|e| net_err("Gemini", e))?;
    let v = read_json(resp, "Gemini").await?;
    if let Some(reason) = v.pointer("/promptFeedback/blockReason").and_then(Value::as_str) {
        bail!("Gemini：请求被拦截（{reason}）");
    }
    let cand = v.pointer("/candidates/0").ok_or_else(|| anyhow!("Gemini：返回里没有结果"))?;
    if let Some(reason) = cand.get("finishReason").and_then(Value::as_str) {
        if reason != "STOP" && reason != "MAX_TOKENS" {
            bail!("Gemini：模型没有正常结束（{reason}）");
        }
    }
    let text: String = cand
        .pointer("/content/parts")
        .and_then(Value::as_array)
        .map(|parts| parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join(""))
        .unwrap_or_default();
    Ok(clean_output(&text))
}

/// 本机离线转写：调用 whisper.cpp 的命令行程序
pub async fn offline_whisper(exe: &str, model: &str, language: &str, wav: Vec<u8>) -> Result<String> {
    if exe.trim().is_empty() || model.trim().is_empty() {
        bail!("本机转写：还没有设置 whisper 程序和模型文件");
    }
    if !std::path::Path::new(exe.trim()).exists() {
        bail!("本机转写：找不到程序 {exe}");
    }
    if !std::path::Path::new(model.trim()).exists() {
        bail!("本机转写：找不到模型 {model}");
    }
    let path = std::env::temp_dir().join(format!("ctrlvibe-{}.wav", std::process::id()));
    tokio::fs::write(&path, wav).await?;
    let mut cmd = tokio::process::Command::new(exe.trim());
    cmd.arg("-m").arg(model.trim()).arg("-f").arg(&path).arg("-nt").arg("-np");
    let lang = if language.trim().is_empty() { "auto" } else { language.trim() };
    cmd.arg("-l").arg(lang);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    let out = tokio::time::timeout(Duration::from_secs(120), cmd.output())
        .await
        .map_err(|_| anyhow!("本机转写：超过 120 秒没有结果"))?
        .map_err(|e| anyhow!("本机转写：无法运行程序：{e}"))?;
    let _ = tokio::fs::remove_file(&path).await;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let last = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").chars().take(120).collect::<String>();
        bail!("本机转写失败：{last}");
    }
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(text.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(""))
}
