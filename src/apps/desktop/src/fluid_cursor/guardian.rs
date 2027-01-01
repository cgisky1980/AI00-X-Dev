//! 光标守护进程（`ai00-x-desktop.exe --fluid-cursor-guardian`）。
//!
//! 覆盖层启用透明系统光标槽位时，由覆盖层会话拉起一个无窗口守护进程，
//! 通过 stdin 管道与父进程保持连接；一旦父进程退出（管道 EOF，无论正常退出还是
//! 被强杀），立即调用 `SPI_SETCURSORS` 恢复系统原生光标，避免桌面光标残留为空白。

use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

const GUARDIAN_ARG: &str = "--fluid-cursor-guardian";

/// 若当前进程由守护参数启动，则进入阻塞等待并在父进程消失后恢复系统光标。
pub fn try_run_from_args() -> bool {
    if !std::env::args().any(|arg| arg == GUARDIAN_ARG) {
        return false;
    }
    let mut stdin = std::io::stdin();
    let mut buf = [0u8; 64];
    loop {
        match stdin.read(&mut buf) {
            Ok(0) => break,
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    crate::fluid_cursor::emergency_restore_cursors();
    true
}

/// 守护进程句柄：持有 stdin 管道；Drop 时关闭管道触发恢复并等待退出。
pub struct GuardianChild {
    child: Child,
}

impl GuardianChild {
    /// 拉起守护进程；失败只返回 None（由调用方记录日志，不阻塞主流程）。
    pub fn spawn() -> Option<Self> {
        let exe = std::env::current_exe().ok()?;
        let mut command = Command::new(exe);
        command
            .arg(GUARDIAN_ARG)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        match command.spawn() {
            Ok(child) => Some(Self { child }),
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
