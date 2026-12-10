//! 宠物资源：导入 ChatGPT / Codex 桌面端的自定义宠物，按官方 hatch-pet 规范解析。
//!
//! 规范来源（openai/skills hatch-pet：codex-pet-contract.md、animation-rows.md、
//! compose_atlas.py、validate_atlas.py）：
//! - 宠物包：`${CODEX_HOME:-$HOME/.codex}/pets/<文件夹>/pet.json` + `spritesheet.webp`
//! - pet.json：`id`、`displayName`、`description`、`spritesheetPath`
//! - 图集：PNG 或 WebP，1536×2288，8 列 × 11 行，每格 192×208，背景透明，没用到的格子全透明
//! - 每行一个动画状态，帧数和每帧时长固定（见 ROW_SPECS）
//!
//! 导入时照 compose_atlas.py 规整：尺寸不对但宽高比误差 ≤ 0.02 就缩放到标准尺寸，
//! 只保留每行用到的格子，透明像素 RGB 清零；再照 validate_atlas.py 检查，
//! 严重问题拒绝导入，其余作为警告返回。规整后的图集存到配置目录 `pets/<id>/sheet.png`。

use anyhow::{anyhow, bail, Context, Result};
use base64::Engine;
use image::{imageops, RgbaImage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

pub const COLUMNS: u32 = 8;
pub const ROWS: u32 = 11;
pub const CELL_W: u32 = 192;
pub const CELL_H: u32 = 208;
pub const ATLAS_W: u32 = COLUMNS * CELL_W;
pub const ATLAS_H: u32 = ROWS * CELL_H;

/// animation-rows.md：下标即行号，(状态名, 每帧时长 ms)，帧数 = 时长个数
const ROW_SPECS: [(&str, &[u32]); ROWS as usize] = [
    ("idle", &[280, 110, 110, 140, 140, 320]),
    ("running-right", &[120, 120, 120, 120, 120, 120, 120, 220]),
    ("running-left", &[120, 120, 120, 120, 120, 120, 120, 220]),
    ("waving", &[140, 140, 140, 280]),
    ("jumping", &[140, 140, 140, 140, 280]),
    ("failed", &[140, 140, 140, 140, 140, 140, 140, 240]),
    ("waiting", &[150, 150, 150, 150, 150, 260]),
    ("running", &[120, 120, 120, 120, 120, 220]),
    ("review", &[150, 150, 150, 150, 150, 280]),
    ("extra-1", &[150, 150, 150, 150, 150, 150, 150, 250]),
    ("extra-2", &[150, 150, 150, 150, 150, 150, 150, 250]),
];

/// validate_atlas.py 的默认阈值
const MIN_USED_PIXELS: u32 = 50;
const NEAR_OPAQUE: f32 = 0.95;
/// compose_atlas.py：宽高比误差在这以内才允许缩放
const ASPECT_TOLERANCE: f32 = 0.02;
/// 防止误选超大文件把内存吃满
const MAX_FILE_BYTES: u64 = 32 * 1024 * 1024;
const PREVIEW_SIDE: u32 = 768;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PetState {
    pub name: String,
    pub row: u32,
    pub frames: u32,
    pub durations_ms: Vec<u32>,
}

/// 11 个动画状态，按行号排
pub fn states() -> Vec<PetState> {
    ROW_SPECS
        .iter()
        .enumerate()
        .map(|(i, (name, d))| PetState { name: (*name).into(), row: i as u32, frames: d.len() as u32, durations_ms: d.to_vec() })
        .collect()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PetInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub cell_w: u32,
    pub cell_h: u32,
    pub cols: u32,
    pub rows: u32,
    pub states: Vec<PetState>,
    /// 规整时修正过、但不影响使用的问题（缩放过、没用到的格子有残留等）
    #[serde(default)]
    pub warnings: Vec<String>,
    pub imported_at: String,
    /// 只在解析预览时带：缩小后的图集 PNG（data URL）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

/// pet.json（codex-pet-contract.md 的 manifest shape）
#[derive(Debug, Default, Clone)]
struct Manifest {
    id: Option<String>,
    display_name: Option<String>,
    description: Option<String>,
    spritesheet_path: Option<String>,
}

fn str_field(v: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| v.get(*k)?.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

impl Manifest {
    fn parse(text: &str) -> Result<Self> {
        let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
            .context(t!("pet.json 不是合法的 JSON", "pet.json is not valid JSON"))?;
        if !v.is_object() {
            bail!(t!("pet.json 应该是一个对象", "pet.json must be an object"));
        }
        Ok(Manifest {
            id: str_field(&v, &["id"]),
            display_name: str_field(&v, &["displayName"]),
            description: str_field(&v, &["description"]),
            spritesheet_path: str_field(&v, &["spritesheetPath"]),
        })
    }
}

// ———————————————————— 规整与校验 ————————————————————

/// 一个格子里 alpha 不为 0 的像素数
fn alpha_count(img: &RgbaImage, x0: u32, y0: u32) -> u32 {
    let mut n = 0;
    for y in y0..y0 + CELL_H {
        for x in x0..x0 + CELL_W {
            if img.get_pixel(x, y)[3] != 0 {
                n += 1;
            }
        }
    }
    n
}

/// 照 compose_atlas.py：缩放到标准尺寸（宽高比要对得上）、只保留每行用到的格子、透明像素 RGB 清零
fn normalize(src: RgbaImage) -> Result<(RgbaImage, Vec<String>)> {
    let mut warnings = Vec::new();
    let (w, h) = src.dimensions();
    let src = if (w, h) == (ATLAS_W, ATLAS_H) {
        src
    } else {
        let ratio = w as f32 / h as f32;
        let want = ATLAS_W as f32 / ATLAS_H as f32;
        if (ratio - want).abs() > ASPECT_TOLERANCE {
            bail!(t!(
                "图集尺寸 {w}×{h} 不符合规范（应为 1536×2288，8 列 × 11 行，每格 192×208）",
                "Atlas size {w}×{h} does not match the spec (1536×2288, 8 columns × 11 rows, 192×208 cells)"
            ));
        }
        warnings.push(t!("图集是 {w}×{h}，已缩放到 1536×2288", "The atlas was {w}×{h}; resized to 1536×2288"));
        imageops::resize(&src, ATLAS_W, ATLAS_H, imageops::FilterType::Lanczos3)
    };
    let mut out = RgbaImage::new(ATLAS_W, ATLAS_H);
    let mut stray = 0u32;
    for (row, (_, d)) in ROW_SPECS.iter().enumerate() {
        let used = d.len() as u32;
        let y0 = row as u32 * CELL_H;
        for col in 0..COLUMNS {
            let x0 = col * CELL_W;
            if col < used {
                let cell = imageops::crop_imm(&src, x0, y0, CELL_W, CELL_H).to_image();
                imageops::replace(&mut out, &cell, x0 as i64, y0 as i64);
            } else if alpha_count(&src, x0, y0) > 0 {
                stray += 1;
            }
        }
    }
    if stray > 0 {
        warnings.push(t!("有 {stray} 个没用到的格子不是全透明，已清空", "{stray} unused cells were not transparent and have been cleared"));
    }
    for p in out.pixels_mut() {
        if p[3] == 0 {
            p.0 = [0, 0, 0, 0];
        }
    }
    Ok((out, warnings))
}

/// 照 validate_atlas.py：用到的格子不能是空的，也不能几乎不透明（背景没抠掉）
fn validate(atlas: &RgbaImage) -> Result<()> {
    let mut errors: Vec<String> = Vec::new();
    let limit = (CELL_W * CELL_H) as f32 * NEAR_OPAQUE;
    for (row, (name, d)) in ROW_SPECS.iter().enumerate() {
        let mut near = 0;
        for col in 0..d.len() as u32 {
            let n = alpha_count(atlas, col * CELL_W, row as u32 * CELL_H);
            let frame = col + 1;
            if n < MIN_USED_PIXELS {
                errors.push(t!("{name} 第 {frame} 帧是空的或太稀疏（{n} 像素）", "{name} frame {frame} is empty or too sparse ({n} pixels)"));
            }
            if n as f32 > limit {
                near += 1;
            }
        }
        if near > 0 {
            errors.push(t!("{name} 有 {near} 帧几乎不透明，背景可能没抠掉", "{name} has {near} nearly opaque frames; the background is probably not transparent"));
        }
    }
    if !errors.is_empty() {
        bail!(errors.join("；"));
    }
    Ok(())
}

fn png_data_url(img: &RgbaImage) -> Result<String> {
    let mut buf = std::io::Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png)?;
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(buf.into_inner())))
}

/// 缩到最长边 PREVIEW_SIDE 的预览，免得把整张图集塞给前端
fn preview(img: &RgbaImage) -> Result<String> {
    let (w, h) = img.dimensions();
    let s = PREVIEW_SIDE as f32 / w.max(h) as f32;
    if s >= 1.0 {
        return png_data_url(img);
    }
    let (pw, ph) = (((w as f32 * s) as u32).max(1), ((h as f32 * s) as u32).max(1));
    png_data_url(&imageops::resize(img, pw, ph, imageops::FilterType::Triangle))
}

// ———————————————————— 导入与存储 ————————————————————

const IMAGE_EXTS: [&str; 2] = ["webp", "png"];

fn is_image(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).map_or(false, |e| IMAGE_EXTS.contains(&e.to_ascii_lowercase().as_str()))
}

/// pet.json 里的路径只能指向宠物文件夹内部
fn safe_rel(p: &Path) -> bool {
    !p.as_os_str().is_empty() && p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

fn dir_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// 没写 spritesheetPath 时找图集：spritesheet.webp → spritesheet.png → 文件夹里第一张 webp/png
fn find_sheet(dir: &Path) -> Result<PathBuf> {
    for name in ["spritesheet.webp", "spritesheet.png"] {
        let p = dir.join(name);
        if p.is_file() {
            return Ok(p);
        }
    }
    let mut imgs: Vec<PathBuf> = std::fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && is_image(p))
        .collect();
    imgs.sort();
    imgs.into_iter()
        .next()
        .ok_or_else(|| anyhow!(t!("文件夹里没有图集（spritesheet.webp / png）", "No spritesheet (webp / png) in the folder")))
}

/// 用户选的路径 → (pet.json, 图集路径, 文件夹名)。接受宠物文件夹、pet.json、单张图集
fn locate(input: &Path) -> Result<(Manifest, PathBuf, String)> {
    let (dir, manifest_path) = if input.is_dir() {
        let p = input.join("pet.json");
        (input.to_path_buf(), p.is_file().then_some(p))
    } else if input.file_name().map_or(false, |n| n.eq_ignore_ascii_case("pet.json")) {
        (input.parent().map(Path::to_path_buf).unwrap_or_default(), Some(input.to_path_buf()))
    } else if is_image(input) {
        let stem = input.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        return Ok((Manifest::default(), input.to_path_buf(), stem));
    } else {
        bail!(t!("请选择宠物文件夹、pet.json 或图集（webp / png）", "Pick a pet folder, pet.json or a spritesheet (webp / png)"));
    };
    let manifest = match manifest_path {
        Some(p) => Manifest::parse(&std::fs::read_to_string(&p).context(t!("读取 pet.json 失败", "Failed to read pet.json"))?)?,
        None => Manifest::default(),
    };
    let sheet = match manifest.spritesheet_path.as_deref() {
        Some(rel) if safe_rel(Path::new(rel)) => dir.join(rel),
        Some(_) => bail!(t!("spritesheetPath 指向了宠物文件夹以外", "spritesheetPath points outside the pet folder")),
        None => find_sheet(&dir)?,
    };
    Ok((manifest, sheet, dir_name(&dir)))
}

/// 按文件内容判断格式：官方只认 PNG 和 WebP
fn decode(path: &Path) -> Result<RgbaImage> {
    let shown = path.display().to_string();
    let len = std::fs::metadata(path).with_context(|| t!("找不到图集：{shown}", "Spritesheet not found: {shown}"))?.len();
    if len > MAX_FILE_BYTES {
        bail!(t!("图集超过 32 MB", "The spritesheet is larger than 32 MB"));
    }
    let reader = image::ImageReader::open(path)?.with_guessed_format()?;
    match reader.format() {
        Some(image::ImageFormat::Png | image::ImageFormat::WebP) => {}
        _ => bail!(t!("图集必须是 PNG 或 WebP", "The spritesheet must be PNG or WebP")),
    }
    let img = reader.decode().context(t!("图集解码失败", "Failed to decode the spritesheet"))?;
    if !img.color().has_alpha() {
        bail!(t!("图集没有透明通道，宠物背景必须是透明的", "The spritesheet has no alpha channel; pet backgrounds must be transparent"));
    }
    Ok(img.to_rgba8())
}

/// 名字 → 文件夹 id：只留小写字母、数字和连字符
fn slug(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let out: String = out.chars().take(48).collect();
    let out = out.trim_end_matches('-');
    if out.is_empty() { "pet".into() } else { out.into() }
}

fn check_id(id: &str) -> Result<()> {
    let ok = !id.is_empty() && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    ok.then_some(()).ok_or_else(|| anyhow!(t!("宠物 id 不合法", "Invalid pet id")))
}

fn analyze(input: &Path) -> Result<(PetInfo, RgbaImage)> {
    let (m, sheet, folder) = locate(input)?;
    let (atlas, warnings) = normalize(decode(&sheet)?)?;
    validate(&atlas)?;
    let name = m.display_name.clone().unwrap_or_else(|| folder.clone());
    let name = if name.trim().is_empty() { "Pet".to_string() } else { name };
    let info = PetInfo {
        id: slug(m.id.as_deref().unwrap_or(&folder)),
        name,
        description: m.description.unwrap_or_default(),
        cell_w: CELL_W,
        cell_h: CELL_H,
        cols: COLUMNS,
        rows: ROWS,
        states: states(),
        warnings,
        imported_at: String::new(),
        preview: None,
    };
    Ok((info, atlas))
}

// ———————————————————— 对外接口 ————————————————————

const META_FILE: &str = "meta.json";
const SHEET_FILE: &str = "sheet.png";

/// 解析但不保存，带缩小后的预览图
pub fn inspect(input: &Path) -> Result<PetInfo> {
    let (mut info, atlas) = analyze(input)?;
    info.preview = Some(preview(&atlas)?);
    Ok(info)
}

/// 解析并保存到 root/<id>/。同一个 id 再导入一次就覆盖（相当于更新这只宠物）
pub fn import(root: &Path, input: &Path) -> Result<PetInfo> {
    let (mut info, atlas) = analyze(input)?;
    check_id(&info.id)?;
    info.imported_at = crate::engine::now_string();
    let dir = root.join(&info.id);
    std::fs::create_dir_all(&dir).context(t!("创建宠物目录失败", "Failed to create the pet folder"))?;
    // 先写临时文件再改名，导入中途失败也不会留下半张图
    let tmp = dir.join(format!("{SHEET_FILE}.tmp"));
    atlas.save_with_format(&tmp, image::ImageFormat::Png).context(t!("保存宠物图集失败", "Failed to save the pet atlas"))?;
    std::fs::rename(&tmp, dir.join(SHEET_FILE))?;
    let tmp = dir.join(format!("{META_FILE}.tmp"));
    std::fs::write(&tmp, serde_json::to_string_pretty(&info)?)?;
    std::fs::rename(&tmp, dir.join(META_FILE))?;
    Ok(info)
}

/// 已导入的宠物，最近导入的排前面；元数据坏掉或缺图集的跳过
pub fn list(root: &Path) -> Vec<PetInfo> {
    let Ok(rd) = std::fs::read_dir(root) else { return Vec::new() };
    let mut pets: Vec<PetInfo> = rd
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.join(SHEET_FILE).is_file())
        .filter_map(|p| std::fs::read_to_string(p.join(META_FILE)).ok())
        .filter_map(|t| serde_json::from_str(&t).ok())
        .collect();
    pets.sort_by(|a, b| b.imported_at.cmp(&a.imported_at));
    pets
}

/// 规整后的图集，PNG data URL
pub fn sheet(root: &Path, id: &str) -> Result<String> {
    check_id(id)?;
    let bytes = std::fs::read(root.join(id).join(SHEET_FILE)).context(t!("找不到这只宠物", "Pet not found"))?;
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

pub fn remove(root: &Path, id: &str) -> Result<()> {
    check_id(id)?;
    let dir = root.join(id);
    if dir.is_dir() {
        std::fs::remove_dir_all(&dir).context(t!("删除宠物失败", "Failed to delete the pet"))?;
    }
    Ok(())
}

/// 给键盘用的帧：按 11 行顺序，取每行的全部有效帧，缩放到设备尺寸（PET_W×PET_H），
/// 转成 RGB565 小端字节。帧号是和行顺序一致的全局序号。
pub fn device_frames(root: &Path, id: &str, w: u32, h: u32) -> Result<Vec<Vec<u8>>> {
    check_id(id)?;
    let path = root.join(id).join(SHEET_FILE);
    let img = image::ImageReader::open(&path)
        .with_context(|| t!("找不到这只宠物", "Pet not found"))?
        .with_guessed_format()?
        .decode()
        .context(t!("读取宠物图集失败", "Failed to read the pet atlas"))?
        .to_rgba8();
    if img.dimensions() != (ATLAS_W, ATLAS_H) {
        bail!(t!("宠物图集尺寸不对", "The pet atlas has the wrong size"));
    }
    let mut out = Vec::new();
    for (row, (_name, durs)) in ROW_SPECS.iter().enumerate() {
        for col in 0..durs.len() as u32 {
            let cell = imageops::crop_imm(&img, col * CELL_W, row as u32 * CELL_H, CELL_W, CELL_H).to_image();
            // 等比缩放到 w×h 内、居中放进 w×h 画布，保持竖屏比例不拉伸
            let s = (w as f32 / CELL_W as f32).min(h as f32 / CELL_H as f32);
            let (tw, th) = (((CELL_W as f32 * s) as u32).max(1), ((CELL_H as f32 * s) as u32).max(1));
            let small = imageops::resize(&cell, tw, th, imageops::FilterType::Triangle);
            let mut canvas = RgbaImage::new(w, h);
            imageops::replace(&mut canvas, &small, ((w - tw) / 2) as i64, ((h - th) / 2) as i64);
            let mut bytes = Vec::with_capacity((w * h * 2) as usize);
            for p in canvas.pixels() {
                // 半透明像素按背景色混合成不透明，否则屏幕上是黑的
                let a = p[3] as u32;
                let mix = |c: u8| ((c as u32 * a + 0x16 * (255 - a)) / 255) as u8;
                let (r, g, b) = (mix(p[0]), mix(p[1]), mix(p[2]));
                let v: u16 = ((r as u16 >> 3) << 11) | ((g as u16 >> 2) << 5) | (b as u16 >> 3);
                // LV_COLOR_16_SWAP=0：小端字节序
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            out.push(bytes);
        }
    }
    Ok(out)
}

/// 本机 ChatGPT / Codex 桌面端的宠物文件夹：${CODEX_HOME:-$HOME/.codex}/pets/<文件夹>
pub fn codex_pets() -> Vec<String> {
    let mut roots = Vec::new();
    if let Some(h) = std::env::var_os("CODEX_HOME") {
        roots.push(PathBuf::from(h).join("pets"));
    }
    for v in ["USERPROFILE", "HOME"] {
        if let Some(h) = std::env::var_os(v) {
            roots.push(PathBuf::from(h).join(".codex").join("pets"));
        }
    }
    let mut out: Vec<String> = Vec::new();
    for r in roots {
        let Ok(rd) = std::fs::read_dir(&r) else { continue };
        for p in rd.flatten().map(|e| e.path()) {
            if p.is_dir() && (p.join("pet.json").is_file() || find_sheet(&p).is_ok()) {
                let s = p.display().to_string();
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    out.sort();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    /// 按规范画一张合规图集：每个用到的格子中间一块 100×120 的不透明色块
    fn spec_atlas(w: u32, h: u32) -> RgbaImage {
        let mut img = RgbaImage::new(ATLAS_W, ATLAS_H);
        for (row, (_, d)) in ROW_SPECS.iter().enumerate() {
            for col in 0..d.len() as u32 {
                let (x0, y0) = (col * CELL_W + 46, row as u32 * CELL_H + 44);
                for y in y0..y0 + 120 {
                    for x in x0..x0 + 100 {
                        img.put_pixel(x, y, Rgba([200, 120 + col as u8 * 10, 60, 255]));
                    }
                }
            }
        }
        if (w, h) == (ATLAS_W, ATLAS_H) { img } else { imageops::resize(&img, w, h, imageops::FilterType::Nearest) }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ctrlvibe-pet-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn states_match_animation_rows() {
        let s = states();
        assert_eq!(s.len(), 11);
        let frames: Vec<u32> = s.iter().map(|x| x.frames).collect();
        assert_eq!(frames, vec![6, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8]);
        assert_eq!(s[0].name, "idle");
        assert_eq!(s[0].durations_ms, vec![280, 110, 110, 140, 140, 320]);
        assert_eq!(s[8].name, "review");
    }

    #[test]
    fn compliant_atlas_passes() {
        let (a, warnings) = normalize(spec_atlas(ATLAS_W, ATLAS_H)).unwrap();
        assert!(warnings.is_empty());
        validate(&a).unwrap();
    }

    #[test]
    fn close_aspect_is_resized_wrong_aspect_rejected() {
        let (a, warnings) = normalize(spec_atlas(768, 1144)).unwrap();
        assert_eq!(a.dimensions(), (ATLAS_W, ATLAS_H));
        assert_eq!(warnings.len(), 1);
        assert!(normalize(RgbaImage::new(1000, 1000)).is_err());
    }

    #[test]
    fn stray_unused_cell_is_cleared() {
        let mut src = spec_atlas(ATLAS_W, ATLAS_H);
        // waving 只用 4 帧，第 7 列画一点残留
        src.put_pixel(6 * CELL_W + 10, 3 * CELL_H + 10, Rgba([255, 0, 0, 255]));
        let (a, warnings) = normalize(src).unwrap();
        assert_eq!(warnings.len(), 1);
        assert_eq!(alpha_count(&a, 6 * CELL_W, 3 * CELL_H), 0);
    }

    #[test]
    fn opaque_background_rejected_and_empty_frame_rejected() {
        let opaque = RgbaImage::from_pixel(ATLAS_W, ATLAS_H, Rgba([0, 0, 0, 255]));
        let (a, _) = normalize(opaque).unwrap();
        assert!(validate(&a).is_err());
        let (mut a, _) = normalize(spec_atlas(ATLAS_W, ATLAS_H)).unwrap();
        for y in 0..CELL_H {
            for x in 0..CELL_W {
                a.put_pixel(x, y, Rgba([0, 0, 0, 0]));
            }
        }
        assert!(validate(&a).is_err());
    }

    #[test]
    fn manifest_and_slug() {
        let m = Manifest::parse("\u{feff}{\"id\":\"mochi\",\"displayName\":\"Mochi\",\"description\":\"A cat.\",\"spritesheetPath\":\"spritesheet.webp\"}").unwrap();
        assert_eq!(m.id.as_deref(), Some("mochi"));
        assert_eq!(m.display_name.as_deref(), Some("Mochi"));
        assert_eq!(m.spritesheet_path.as_deref(), Some("spritesheet.webp"));
        assert_eq!(slug("My Cat!! v2"), "my-cat-v2");
        assert_eq!(slug("小猫"), "pet");
        assert!(!safe_rel(Path::new("../x.webp")));
    }

    #[test]
    fn import_list_sheet_remove_roundtrip() {
        let src = temp_dir("src").join("mochi-folder");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("pet.json"), r#"{"id":"mochi","displayName":"Mochi","description":"A cat.","spritesheetPath":"spritesheet.png"}"#).unwrap();
        spec_atlas(ATLAS_W, ATLAS_H).save(src.join("spritesheet.png")).unwrap();
        let root = temp_dir("store");
        let info = import(&root, &src).unwrap();
        assert_eq!((info.id.as_str(), info.name.as_str()), ("mochi", "Mochi"));
        assert_eq!(list(&root).len(), 1);
        assert!(sheet(&root, "mochi").unwrap().starts_with("data:image/png;base64,"));
        assert!(sheet(&root, "../x").is_err());
        remove(&root, "mochi").unwrap();
        assert!(list(&root).is_empty());
        let _ = std::fs::remove_dir_all(src.parent().unwrap());
        let _ = std::fs::remove_dir_all(&root);
    }
}
