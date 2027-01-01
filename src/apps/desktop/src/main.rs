// Hide console window in Windows release builds.
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

fn main() {
    // 任务栏守护进程模式：Dock 接管任务栏期间拉起，父进程退出/被杀后恢复系统任务栏
    if ai00_x_desktop_lib::taskbar::try_run_from_args() {
        return;
    }
    // 流体光标守护进程模式：由覆盖层会话拉起，等待父进程退出后恢复系统原生光标
    if ai00_x_desktop_lib::fluid_cursor::try_run_guardian() {
        return;
    }
    std::env::set_var("RUST_MIN_STACK", "8388608"); // 8MB
    match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime.block_on(ai00_x_desktop_lib::run()),
        Err(error) => eprintln!("[FATAL] failed to build tokio runtime: {error}"),
    }
}
