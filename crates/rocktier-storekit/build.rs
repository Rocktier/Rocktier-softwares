//! 在 macOS 上把 shim/StoreKitShim.swift 编成静态库并链接。
//!
//! 只有 macOS 目标才做任何事；Windows/Linux 的 direct 包完全不触碰 Swift，
//! 保持本地零依赖可编译。
//!
//! universal 构建（`--target universal-apple-darwin`）会按架构各跑一遍
//! 本脚本，TARGET_ARCH 决定编哪一份 Swift 目标，最后由 tauri 侧 lipo 合并。

use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=shim/StoreKitShim.swift");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    if std::env::var_os("CARGO_FEATURE_STOREKIT").is_none() {
        return;
    }

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    // 与 cargo 的部署目标保持一致，避免 ld 的 version-min 不匹配。
    let min = std::env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "12.0".to_string());
    let target = match arch.as_str() {
        "aarch64" => format!("arm64-apple-macosx{min}"),
        "x86_64" => format!("x86_64-apple-macosx{min}"),
        other => panic!("unsupported macOS arch for StoreKit shim: {other}"),
    };

    let lib_path = out_dir.join("librocktier_storekit_shim.a");
    let status = Command::new("xcrun")
        .args([
            "swiftc",
            "-O",
            "-swift-version",
            "5",
            "-emit-library",
            "-static",
            "-module-name",
            "RocktierStoreKit",
            "-target",
            target.as_str(),
            "shim/StoreKitShim.swift",
            "-o",
        ])
        .arg(&lib_path)
        .status()
        .expect("failed to run swiftc (Xcode command line tools required)");
    assert!(status.success(), "swiftc failed to build StoreKitShim.swift");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=rocktier_storekit_shim");

    // Swift 运行时随系统提供，但 rustc 的链接器不会自动带上它的搜索路径。
    let sdk = Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    if !sdk.is_empty() {
        println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    }
    // Swift 5 兼容库在 toolchain（不是 SDK）的 usr/lib/swift/macosx：
    // 缺这条搜索路径时 ld 报 swiftCompatibility56/Packs auto-link not found。
    let toolchain_swift = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            PathBuf::from(String::from_utf8_lossy(&o.stdout).trim().to_string())
                .parent()
                .and_then(|p| p.parent())
                .map(|p| p.join("lib").join("swift").join("macosx"))
        });
    if let Some(dir) = toolchain_swift {
        println!("cargo:rustc-link-search=native={}", dir.display());
    }
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-lib=dylib=swiftCore");
    println!("cargo:rustc-link-lib=dylib=swift_Concurrency");

    println!("cargo:rustc-link-lib=framework=StoreKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
}
