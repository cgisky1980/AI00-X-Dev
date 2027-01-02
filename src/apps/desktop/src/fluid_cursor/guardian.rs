//! 光标守护进程（`ai00-x-desktop.exe --fluid-cursor-guardian <parent_pid>`）。
//!
//! 覆盖层启用透明系统光标槽位时，由覆盖层会话拉起一个无窗口守护进程：
//! - 通过 stdin 管道保持与父进程的连接，父进程退出/被强杀导致管道 EOF 时立即恢复；
//! - 同时按父进程 PID 同步等待进程句柄退出（防止管道写端被其他子进程意外继承导致收不到 EOF）；
//! - 服务结束后以 `SPI_SETCURSORS` 恢复系统原生光标，避免桌面光标残留为空白。

use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const HEARTBEAT: Duration = Duration::from_millis(200);
const TIMEOUT: Duration = Duration::from_secs(2);

pub(super) fn foreground_available() -> bool {
    // SAFETY: 只查询当前输入桌面的前台窗口，不打开或切换安全桌面。
    unsafe {
        !windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow()
            .0
            .is_null()
    }
}

fn should_restore(input: bool, elapsed: Duration, restored: bool) -> bool {
    !restored && (!input || elapsed >= TIMEOUT)
}

#[cfg(test)]
#[path = "../../test/cursor_watchdog.rs"]
mod tests;

const GUARDIAN_ARG: &str = "--fluid-cursor-guardian";

/// 若当前进程由守护参数启动，则阻塞等待父进程退出并在退出前恢复系统光标。
pub fn try_run_from_args() -> bool {
    let args: Vec<String> = std::env::args().collect();
    let mut is_guardian = false;
    let mut parent_pid: Option<u32> = None;
    for (index, arg) in args.iter().enumerate() {
        if arg == GUARDIAN_ARG {
            is_guardian = true;
            if let Some(next) = args.get(index + 1) {
                parent_pid = next.parse::<u32>().ok();
            }
        }
    }
    if !is_guardian {
        return false;
    }

    // 线程：读取 stdin 直到 EOF（父进程关闭管道 / 正常退出 / 被强杀）。
    let heartbeat = Arc::new(Mutex::new(Some(Instant::now())));
    let worker = Arc::clone(&heartbeat);
    let _ = std::thread::Builder::new()
        .name("fluid-cursor-guardian-stdin".to_string())
        .spawn(move || {
            let mut stdin = std::io::stdin();
            let mut buf = [0u8; 64];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) => break,
                    Ok(_) => {
                        if let Ok(mut last) = worker.lock() {
                            *last = Some(Instant::now());
                        }
                    }
                    Err(_) => break,
                }
            }
            if let Ok(mut last) = worker.lock() {
                *last = None;
            }
        });

    // 主线程：同步等待父进程句柄（若可用），并轮询 stdin EOF 标志，任一满足即恢复。
    let parent_handle = parent_pid.and_then(open_parent_process);
    let mut restored = false;
    loop {
        let Some(last) = heartbeat.lock().ok().and_then(|value| *value) else {
            break;
        };
        let mut pt = windows::Win32::Foundation::POINT::default();
        // SAFETY: GetCursorPos 只写入当前栈上的 POINT。
        let input = foreground_available()
            && unsafe { windows::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt) }.is_ok();
        let elapsed = last.elapsed();
        if should_restore(input, elapsed, restored) {
            crate::fluid_cursor::emergency_restore_cursors();
            restored = true;
        } else if input && elapsed < TIMEOUT {
            restored = false;
        }
        if let Some(handle) = parent_handle {
            // SAFETY: handle 由 OpenProcess 成功返回，仅用于同步等待查询。
            let signaled = unsafe {
                windows::Win32::System::Threading::WaitForSingleObject(handle, 0)
                    == windows::Win32::Foundation::WAIT_OBJECT_0
            };
            if signaled {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    if let Some(handle) = parent_handle {
        // SAFETY: 关闭本进程打开的父进程句柄。
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(handle);
        }
    }

    crate::fluid_cursor::emergency_restore_cursors();
    true
}

#[cfg(target_os = "windows")]
fn open_parent_process(pid: u32) -> Option<windows::Win32::Foundation::HANDLE> {
    // SAFETY: OpenProcess 仅请求同步权限，对任意同会话进程安全。
    unsafe {
        windows::Win32::System::Threading::OpenProcess(
            windows::Win32::System::Threading::PROCESS_SYNCHRONIZE,
            false,
            pid,
        )
        .ok()
        .filter(|handle| !handle.0.is_null())
    }
}

#[cfg(not(target_os = "windows"))]
fn open_parent_process(_pid: u32) -> Option<()> {
    None
}

/// 守护进程句柄：持有 stdin 管道；Drop 时关闭管道触发恢复并等待退出。
pub struct GuardianChild {
    child: Child,
    last_sent: Instant,
}

impl GuardianChild {
    pub fn pulse(&mut self) -> bool {
        if self.last_sent.elapsed() < HEARTBEAT {
            return true;
        }
        self.last_sent = Instant::now();
        self.child
            .stdin
            .as_mut()
            .is_some_and(|pipe| pipe.write_all(&[1]).is_ok())
    }

    /// 拉起守护进程；失败只返回 None（由调用方记录日志，不阻塞主流程）。
    pub fn spawn() -> Option<Self> {
        let exe = std::env::current_exe().ok()?;
        let parent_pid = std::process::id().to_string();
        let spawn_with_flags = |flags: u32| -> std::io::Result<Child> {
            let mut command = Command::new(&exe);
            command
                .arg(GUARDIAN_ARG)
                .arg(&parent_pid)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(flags);
            }
            #[cfg(not(target_os = "windows"))]
            let _ = flags;
            command.spawn()
        };

        #[cfg(target_os = "windows")]
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        #[cfg(target_os = "windows")]
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        #[cfg(not(target_os = "windows"))]
        const CREATE_NO_WINDOW: u32 = 0;
        #[cfg(not(target_os = "windows"))]
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0;

        // 优先从 Job Object 脱离（主进程若在带 KILL_ON_JOB_CLOSE 的作业内，守护进程不能被连带杀死）；
        // 作业不允许 breakaway 时退回普通无窗口启动。
        let spawned = spawn_with_flags(CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB)
            .or_else(|_| spawn_with_flags(CREATE_NO_WINDOW));
        match spawned {
            Ok(child) => Some(Self {
                child,
                last_sent: Instant::now(),
            }),
            Err(error) => {
                log::warn!("[fluid-cursor] failed to spawn cursor guardian: {error}");
                None
            }
        }
    }
}

impl Drop for GuardianChild {
    fn drop(&mut self) {
        // 先关闭 stdin 让守护进程感知父会话结束并恢复光标，再短等待回收。
        drop(self.child.stdin.take());
        for _ in 0..30 {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(10)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
