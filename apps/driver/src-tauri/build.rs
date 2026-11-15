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
}
