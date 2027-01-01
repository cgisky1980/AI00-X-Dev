// Hide console window in Windows release builds.
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() {
    // 任务栏守护进程模式：Dock 接管任务栏期间拉起，父进程退出/被杀后恢复系统任务栏
    if ai00_x_desktop_lib::taskbar::try_run_from_args() {
        return;
    }
    std::env::set_var("RUST_MIN_STACK", "8388608"); // 8MB
    ai00_x_desktop_lib::run().await
}
