fn main() {
    // Ensure Cargo regenerates the Windows executable resources when the
    // bundled application icons or Tauri configuration are updated.
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");

    tauri_build::build()
}
