#[cfg(windows)]
mod platform {
    use std::io::ErrorKind;
    use std::path::PathBuf;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const VALUE_NAME: &str = "Taskify";

    fn current_exe() -> Result<PathBuf, String> {
        std::env::current_exe().map_err(|error| format!("无法获取程序路径: {error}"))
    }

    fn launch_command() -> Result<String, String> {
        let exe = current_exe()?;
        Ok(format!("\"{}\" --hidden", exe.display()))
    }

    pub fn is_enabled() -> bool {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let Ok(key) = hkcu.open_subkey(RUN_KEY) else {
            return false;
        };
        let Ok(value) = key.get_value::<String, _>(VALUE_NAME) else {
            return false;
        };
        match current_exe() {
            Ok(exe) => {
                let exe = exe.to_string_lossy().to_lowercase();
                value.to_lowercase().contains(&exe)
            }
            Err(_) => !value.trim().is_empty(),
        }
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if enabled {
            let (key, _) = hkcu
                .create_subkey(RUN_KEY)
                .map_err(|error| format!("打开启动项注册表失败: {error}"))?;
            let command = launch_command()?;
            key.set_value(VALUE_NAME, &command)
                .map_err(|error| format!("写入启动项失败: {error}"))?;
            return Ok(());
        }

        let Ok(key) = hkcu.open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE) else {
            return Ok(());
        };
        match key.delete_value(VALUE_NAME) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("删除启动项失败: {error}")),
        }
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn is_enabled() -> bool {
        false
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        if enabled {
            Err("autostart is only supported on Windows".to_string())
        } else {
            Ok(())
        }
    }
}

pub use platform::{is_enabled, set_enabled};
