fn main() {
    // Swift compatibility archives live under the selected toolchain's usr
    // directory, with or without a full Xcode installation.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // cc chooses the target architecture and SDK even when building the
        // Intel package on Apple silicon. No Swift runtime or plugin needed.
        let camera = "src/capture/mac_camera.m";
        println!("cargo:rerun-if-changed={camera}");
        cc::Build::new()
            .file(camera)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("stillcut_camera");
        for framework in [
            "AVFoundation",
            "CoreImage",
            "CoreMedia",
            "CoreVideo",
            "VideoToolbox",
            "Foundation",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
        if let Ok(compiler) = std::process::Command::new("xcrun")
            .args(["--find", "swiftc"])
            .output()
            && compiler.status.success()
            && let Some(prefix) =
                std::path::Path::new(String::from_utf8_lossy(&compiler.stdout).trim())
                    .ancestors()
                    .nth(2)
        {
            let path = prefix.join("lib/swift/macosx");
            if path.is_dir() {
                println!("cargo:rustc-link-search=native={}", path.display());
            }
        }
    }
    println!("cargo:rerun-if-env-changed=STILLCUT_DESKTOP_ORIGIN");
    println!("cargo:rerun-if-env-changed=STILLCUT_SMOKE_ID");
    tauri_build::build()
}
