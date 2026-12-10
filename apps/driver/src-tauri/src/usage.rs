//! 本机 AI CLI 的额度与用量，给键盘屏幕最下面一行用。
//! - Codex：$CODEX_HOME（默认 ~/.codex）/sessions 下会话日志的 token_count 事件，带 rate_limits 额度。
//! - Claude Code：~/.claude/projects 下会话日志里每条回复的 usage。本地没有额度数据，只能统计用量。
//! 后台每 60 秒扫一次；屏幕合成时只读缓存，不在状态锁里碰磁盘。

use chrono::{DateTime, Local, Timelike};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{Duration, SystemTime};

#[derive(Clone, Debug, Default)]
pub struct CodexLimit {
    pub used: f32,
    pub window_min: u32,
    /// Unix 秒，0 表示未知
    pub resets_at: i64,
}

impl CodexLimit {
    /// 剩余百分比；已过重置时间就按满额算
    pub fn remaining(&self) -> u32 {
        let now = chrono::Utc::now().timestamp();
        if self.resets_at > 0 && self.resets_at <= now {
            return 100;
        }
        (100.0 - self.used).clamp(0.0, 100.0).round() as u32
    }

    pub fn reset_time(&self) -> String {
        DateTime::from_timestamp(self.resets_at, 0)
            .filter(|_| self.resets_at > 0)
            .map(|d| d.with_timezone(&Local).format("%H:%M").to_string())
            .unwrap_or_else(|| "--:--".into())
    }
}

#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    /// 5 小时窗口
    pub codex_primary: Option<CodexLimit>,
    /// 周窗口
    pub codex_secondary: Option<CodexLimit>,
    /// 今天的 token 数
    pub codex_today: Option<u64>,
    pub claude_today: Option<u64>,
}

static CACHE: RwLock<Option<Snapshot>> = RwLock::new(None);

pub fn snapshot() -> Snapshot {
    CACHE.read().ok().and_then(|c| c.clone()).unwrap_or_default()
}

pub async fn run() {
    loop {
        if let Ok(s) = tauri::async_runtime::spawn_blocking(scan).await {
            if let Ok(mut c) = CACHE.write() {
                *c = Some(s);
            }
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
}

fn scan() -> Snapshot {
    let mut s = Snapshot::default();
    let codex = std::env::var_os("CODEX_HOME").map(PathBuf::from).or_else(|| home().map(|h| h.join(".codex")));
    if let Some(dir) = codex {
        scan_codex(&dir.join("sessions"), &mut s);
    }
    if let Some(h) = home() {
        s.claude_today = scan_claude(&h.join(".claude").join("projects"));
    }
    s
}

fn midnight() -> SystemTime {
    SystemTime::now() - Duration::from_secs(Local::now().num_seconds_from_midnight() as u64)
}

fn is_today(ts: &str) -> bool {
    DateTime::parse_from_rfc3339(ts).map_or(false, |d| d.with_timezone(&Local).date_naive() == Local::now().date_naive())
}

/// 递归找 since 之后改过的 .jsonl
fn jsonl_files(dir: &Path, since: SystemTime, out: &mut Vec<(SystemTime, PathBuf)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(md) = e.metadata() else { continue };
        if md.is_dir() {
            jsonl_files(&p, since, out);
        } else if p.extension().map_or(false, |x| x == "jsonl") {
            if let Ok(m) = md.modified() {
                if m >= since {
                    out.push((m, p));
                }
            }
        }
    }
}

fn limit(v: &Value) -> Option<CodexLimit> {
    Some(CodexLimit {
        used: v.get("used_percent")?.as_f64()? as f32,
        window_min: v["window_minutes"].as_u64().unwrap_or(0) as u32,
        resets_at: v["resets_at"].as_i64().unwrap_or(0),
    })
}

/// 额度取最近一个会话里最后一次上报；今日用量累加今天每次请求的 last_token_usage
fn scan_codex(dir: &Path, s: &mut Snapshot) {
    let mut files = Vec::new();
    jsonl_files(dir, SystemTime::now() - Duration::from_secs(7 * 86400), &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let today = Local::now().date_naive();
    let (mut total, mut any) = (0u64, false);
    for (i, (m, p)) in files.iter().enumerate() {
        let today_file = DateTime::<Local>::from(*m).date_naive() == today;
        if i > 0 && !today_file {
            break;
        }
        let Ok(text) = std::fs::read_to_string(p) else { continue };
        for line in text.lines().filter(|l| l.contains("\"token_count\"")) {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            let pl = &v["payload"];
            if i == 0 {
                let r = &pl["rate_limits"];
                if let Some(x) = limit(&r["primary"]) {
                    s.codex_primary = Some(x);
                }
                if let Some(x) = limit(&r["secondary"]) {
                    s.codex_secondary = Some(x);
                }
            }
            if is_today(v["timestamp"].as_str().unwrap_or("")) {
                if let Some(n) = pl["info"]["last_token_usage"]["total_tokens"].as_u64() {
                    total += n;
                    any = true;
                }
            }
        }
    }
    if any {
        s.codex_today = Some(total);
    }
}

/// 今天每条回复的输入 + 输出 + 写缓存 token；同一条回复流式写多行，按 id 取最大值
fn scan_claude(dir: &Path) -> Option<u64> {
    let mut files = Vec::new();
    jsonl_files(dir, midnight(), &mut files);
    let mut per_msg: HashMap<String, u64> = HashMap::new();
    let mut anon = 0u64;
    for (_, p) in files {
        let Ok(text) = std::fs::read_to_string(&p) else { continue };
        for line in text.lines().filter(|l| l.contains("\"usage\"")) {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            if !is_today(v["timestamp"].as_str().unwrap_or("")) {
                continue;
            }
            let m = &v["message"];
            let u = &m["usage"];
            if !u.is_object() {
                continue;
            }
            let n: u64 = ["input_tokens", "output_tokens", "cache_creation_input_tokens"].iter().map(|k| u[*k].as_u64().unwrap_or(0)).sum();
            match m["id"].as_str() {
                Some(id) => {
                    let e = per_msg.entry(id.to_string()).or_insert(0);
                    *e = (*e).max(n);
                }
                None => anon += n,
            }
        }
    }
    (!per_msg.is_empty() || anon > 0).then(|| per_msg.values().sum::<u64>() + anon)
}

// ———————————————————— 渲染 ————————————————————

use crate::config::{BottomLine, ScreenConfig};
use crate::i18n::tr;

/// token 数压成短文本：950 / 35k / 1.2M
pub fn fmt_tokens(n: u64) -> String {
    match n {
        0..=999 => n.to_string(),
        1_000..=999_999 => format!("{}k", (n as f64 / 1e3).round() as u64),
        _ if n < 10_000_000 => format!("{:.1}M", n as f64 / 1e6),
        _ => format!("{}M", (n as f64 / 1e6).round() as u64),
    }
}

fn pct(l: &Option<CodexLimit>) -> String {
    l.as_ref().map(|x| format!("{}%", x.remaining())).unwrap_or_else(|| "--".into())
}

fn tok(n: Option<u64>) -> String {
    n.map(fmt_tokens).unwrap_or_else(|| "--".into())
}

/// 自定义文字里的占位符换成实际值；认不出的原样保留
pub fn fill(text: &str, s: &Snapshot) -> String {
    let reset = s.codex_primary.as_ref().map(|l| l.reset_time()).unwrap_or_else(|| "--:--".into());
    text.replace("{codex5h}", &pct(&s.codex_primary))
        .replace("{codexWeek}", &pct(&s.codex_secondary))
        .replace("{codexReset}", &reset)
        .replace("{codexToday}", &tok(s.codex_today))
        .replace("{claudeToday}", &tok(s.claude_today))
}

fn render(cfg: &ScreenConfig, s: &Snapshot) -> String {
    match cfg.bottom {
        BottomLine::Record => String::new(),
        BottomLine::CodexQuota => {
            if s.codex_primary.is_none() && s.codex_secondary.is_none() {
                return tr("Codex 暂无额度数据", "Codex: no quota data").into();
            }
            format!("5h {} · {} {}", pct(&s.codex_primary), tr("周", "wk"), pct(&s.codex_secondary))
        }
        BottomLine::CodexUsage => format!("Codex {} {}", tr("今日", "today"), tok(s.codex_today)),
        BottomLine::ClaudeUsage => format!("Claude {} {}", tr("今日", "today"), tok(s.claude_today)),
        BottomLine::Custom => fill(cfg.bottom_text.trim(), s).chars().take(60).collect(),
    }
}

/// 屏幕最下面一行空闲时的文字；返回空串表示用固件默认的「Record 待命」
pub fn line(cfg: &ScreenConfig) -> String {
    if cfg.bottom == BottomLine::Record {
        return String::new();
    }
    render(cfg, &snapshot())
}

/// 选了 Codex 剩余额度时画成进度条：(标签, 剩余%)，5 小时在前、周在后；没有数据时返回空
pub fn bars(cfg: &ScreenConfig) -> Vec<(String, u8)> {
    if cfg.bottom != BottomLine::CodexQuota {
        return Vec::new();
    }
    let s = snapshot();
    let mut out = Vec::new();
    if let Some(l) = &s.codex_primary {
        out.push(("5h".to_string(), l.remaining().min(100) as u8));
    }
    if let Some(l) = &s.codex_secondary {
        out.push((tr("周", "Wk").to_string(), l.remaining().min(100) as u8));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(bottom: BottomLine, text: &str) -> ScreenConfig {
        ScreenConfig { brightness: 80, clock24h: true, bottom, bottom_text: text.into(), pet_id: String::new() }
    }

    fn snap() -> Snapshot {
        let far = chrono::Utc::now().timestamp() + 3600;
        Snapshot {
            codex_primary: Some(CodexLimit { used: 59.0, window_min: 300, resets_at: far }),
            codex_secondary: Some(CodexLimit { used: 25.0, window_min: 10080, resets_at: far }),
            codex_today: Some(1_234_567),
            claude_today: None,
        }
    }

    #[test]
    fn tokens_are_short() {
        assert_eq!(fmt_tokens(950), "950");
        assert_eq!(fmt_tokens(35_400), "35k");
        assert_eq!(fmt_tokens(1_234_567), "1.2M");
        assert_eq!(fmt_tokens(42_000_000), "42M");
    }

    #[test]
    fn expired_window_counts_as_full() {
        let l = CodexLimit { used: 90.0, window_min: 300, resets_at: 1 };
        assert_eq!(l.remaining(), 100);
    }

    #[test]
    fn templates_render() {
        let s = snap();
        assert_eq!(render(&cfg(BottomLine::Record, ""), &s), "");
        assert!(render(&cfg(BottomLine::CodexQuota, ""), &s).contains("41%"));
        assert!(render(&cfg(BottomLine::CodexUsage, ""), &s).ends_with("1.2M"));
        assert!(render(&cfg(BottomLine::ClaudeUsage, ""), &s).ends_with("--"));
        assert_eq!(render(&cfg(BottomLine::Custom, "C {codex5h}/{codexWeek} {x}"), &s), "C 41%/75% {x}");
    }
}
