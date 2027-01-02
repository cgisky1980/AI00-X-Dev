// Hide console window in Windows release builds.
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

#[cfg(windows)]
mod file_menu;

fn main() {
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--file-menu")) {
        let Some(path) = std::env::args_os().nth(2) else {
            std::process::exit(2)
        };
        std::process::exit(i32::from(file_menu::show(&path).is_err()));
    }
    // 任务栏守护进程模式：Dock 接管任务栏期间拉起，父进程退出/被杀后恢复系统任务栏
    if ai00_x_desktop_lib::taskbar::try_run_from_args() {
        return;
    }
    #[cfg(windows)]
    if let Err(error) = ai00_x_desktop_lib::taskbar::prepare_shell() {
        eprintln!("{error}");
        std::process::exit(1);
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
        Ok(runtime) => {
            runtime.block_on(ai00_x_desktop_lib::run());
            // Tauri 事件循环正常返回（例如最后一个窗口关闭）时的兜底恢复：
            // 停止覆盖层并恢复系统原生光标，避免退出后光标残留为空白。
            ai00_x_desktop_lib::fluid_cursor::shutdown();
            ai00_x_desktop_lib::fluid_cursor::emergency_restore_cursors();
        }
        Err(error) => eprintln!("[FATAL] failed to build tokio runtime: {error}"),
    }
}
