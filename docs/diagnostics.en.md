# Diagnostic logs

[中文](diagnostics.md) · [English](diagnostics.en.md) · [Documentation](README.en.md)

Open **设置 → 关于与更新 → 诊断日志 → 打开日志目录** (Settings → About and Updates → Diagnostic logs → Open log folder). The app opens Explorer on Windows or Finder on macOS and displays the actual directory for copying.

Studio stores logs separately. Importing settings leaves older logs in the original `com.personal.translator` directory. For Studio issues, use the directory for your platform below.

| Platform | Default Studio log directory |
| --- | --- |
| Windows | `%APPDATA%\com.personal.translator.studio\logs` |
| macOS | `~/Library/Application Support/com.personal.translator.studio/logs` |

Files use the computer's local date, such as `translator-2026-11-17.log`; timestamps include the local time zone. The app retains **today and the previous six dates**. Cleanup runs at startup, on the first write of a new day, when opening the folder, and hourly while the app is running. After the app has been closed, the next launch catches up.

Each daily file is capped at 5 MiB. A single limit notice is appended when the cap is reached; logging resumes in the next day's file. Cleanup only deletes this app's ordinary `translator-YYYY-MM-DD.log` files, leaving unrelated files, directories and symbolic links alone.

Events include application version, operating system, translation start/pause, engine, connection state, retry attempt and predefined error category. `live_paused reason=requested` identifies an intentional pause or activity switch; `reason=auto_failure` identifies an automatic failure stop. `retry_scheduled` records a reconnect attempt. Common categories include `timeout`, `network`, `capture`, `output` and `backpressure`.

After a failure pauses translation, look for `retry_scheduled` and `live_started` with `reason=auto_failure`. These show when the app scheduled recovery and when the attempt began. Look for `state=connected` to confirm the connection came back.

For error notifications, the `detail` field includes a redacted copy of the message. When the category is `unknown`, check the message at the same timestamp for a description or provider error code. The app masks credentials and file paths and omits request bodies echoed by a provider. A logging failure does not interrupt translation.

When reporting an interruption, note its approximate time and share the relevant daily `.log` file. Include the previous day if the issue crossed midnight. Settings files and recordings are not needed.
