fn main() {
    // 应用清单（启用 comctl32 v6）不交给 tauri-build 嵌，改为自己嵌进所有产物：
    // 这样 cargo test 生成的测试程序也带清单，否则在 Windows 上因找不到 TaskDialogIndirect 入口而无法启动
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("tauri-build 失败");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=windows/manifest.rc");
        println!("cargo:rerun-if-changed=windows/app.manifest");
        embed_resource::compile_for_everything("windows/manifest.rc", embed_resource::NONE)
            .manifest_required()
            .expect("嵌入应用清单失败");
    }
    println!("cargo:rustc-check-cfg=cfg(apple_asr)");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_apple_asr();
    }
}

/// 把 macos/apple_asr.swift 编成静态库链进来（苹果自带语音识别）。编不出来时只给警告，
/// 此时「苹果语音识别」选项会提示不可用，其余功能不受影响。
fn build_apple_asr() {
    use std::process::Command;
    println!("cargo:rerun-if-changed=macos/apple_asr.swift");
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        _ => "x86_64",
    };
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let lib = out.join("libcvapple.a");
    let ok = Command::new("swiftc")
        .args(["-emit-library", "-static", "-parse-as-library", "-O", "-module-name", "cvapple", "-target"])
        .arg(format!("{arch}-apple-macos11.0"))
        .arg("-o")
        .arg(&lib)
        .arg("macos/apple_asr.swift")
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ok {
        println!("cargo:warning=swiftc 编译 apple_asr.swift 失败，苹果语音识别将不可用（需要安装 Xcode 命令行工具）");
        return;
    }
    println!("cargo:rustc-cfg=apple_asr");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=cvapple");
    for f in ["Speech", "AVFoundation", "Foundation"] {
        println!("cargo:rustc-link-lib=framework={f}");
    }
    // Swift 运行库：系统自带（macOS 12+ 在 /usr/lib/swift），再补上 SDK 里的，兼容 11
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    if let Ok(o) = Command::new("xcrun").args(["--show-sdk-path"]).output() {
        let sdk = String::from_utf8_lossy(&o.stdout).trim().to_string();
        if !sdk.is_empty() {
            println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
        }
    }
    if let Ok(o) = Command::new("xcrun").args(["--find", "swiftc"]).output() {
        let p = String::from_utf8_lossy(&o.stdout).trim().to_string();
        if let Some(bin) = std::path::Path::new(&p).parent() {
            if let Some(root) = bin.parent() {
                println!("cargo:rustc-link-search=native={}/lib/swift/macosx", root.display());
            }
        }
    }
}
