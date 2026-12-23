fn main() {
    println!("cargo:rustc-check-cfg=cfg(stillcut_mac_fixture)");
    // Swift compatibility archives live under the selected toolchain's usr
    // directory, with or without a full Xcode installation.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // cc chooses the target architecture and SDK even when building the
        // Intel package on Apple silicon. No Swift runtime or plugin needed.
        let camera = "src/capture/mac_camera.m";
        let replay = "src/capture/replay_mac.m";
        let browser_icon = "src/browser_icon.m";
        let wallpaper = "src/wallpapers/image_io.m";
        // The private test identity is set only by desktop/tests/isolated.mjs.
        if std::env::var_os("STILLCUT_SMOKE_ID").is_some()
            && std::env::var("PROFILE").as_deref() == Ok("debug")
        {
            println!("cargo:rustc-cfg=stillcut_mac_fixture");
            println!("cargo:rerun-if-changed=tests/fixtures/owned_window.m");
            cc::Build::new()
                .file("tests/fixtures/owned_window.m")
                .flag("-fobjc-arc")
                .flag("-fblocks")
                .compile("stillcut_owned_window");
        }
        println!("cargo:rerun-if-changed={browser_icon}");
        println!("cargo:rerun-if-changed={wallpaper}");
        println!("cargo:rerun-if-changed={camera}");
        println!("cargo:rerun-if-changed={replay}");
        cc::Build::new()
            .file(camera)
            .file(replay)
            .file(browser_icon)
            .file(wallpaper)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("stillcut_camera");
        for framework in [
            "AVFoundation",
            "CoreImage",
            "ImageIO",
            "CoreGraphics",
            "CoreMedia",
            "CoreVideo",
            "VideoToolbox",
            "Foundation",
            "AppKit",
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
