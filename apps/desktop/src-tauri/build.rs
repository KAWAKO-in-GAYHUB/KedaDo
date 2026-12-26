fn main() {
    // Windows embeds the ICO as a linker resource, independently of the web assets.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    tauri_build::build()
}
