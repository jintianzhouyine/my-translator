# Bilingual live captions

[中文](live-subtitles.md) · [English](live-subtitles.en.md) · [Documentation](README.en.md)

The current app interface is primarily Chinese. Chinese menu labels below identify the controls shown in the app.

In **设置 → 显示设置** (Settings → Display), enable **双语字幕（原文＋译文）** (bilingual captions: source + translation). Each live caption shows the source above its translation. Turn it off to show translations only. You can also switch it through **更多 → 双语字幕** (More → Bilingual captions) in the live view. Changes take effect immediately, are saved for the next launch, and do not pause the call or change audio output.

The side-by-side button in **更多** switches to separate source and translation columns. Turning bilingual captions off temporarily hides the source column; turning it back on restores the layout selected in the current app run. The content preference is saved across launches; the stacked/side-by-side layout is a choice for the current run.

Source text and translations may arrive at different times. Qwen pairs them using the service's sentence IDs. If a translation arrives first, the app shows **等待原文…** (Waiting for source…) and fills in the source in the same segment when it arrives. It does not translate the result back to invent a source transcript. Qwen 3.8 transcription is enabled by default and does not require a separate ASR integration. The display preference also applies to Soniox, OpenAI and local mode whenever they return source text.

Copied and saved sessions still include the source and translation received by the app. Hiding text does not delete or edit the history. [Audio-file translation](audio-file-translation.en.md) has independent display and export options.

Enable **桌面字幕** (Desktop captions) in **设置 → 显示设置** to show recent conversation in a separate transparent, always-on-top window. The live view's **更多 → 桌面字幕** also toggles it. Drag the captions to move the window; hover to reveal its close button. Closing the caption window switches the preference off.

Choose source only, translation only, or both, and your speech, the other person's speech, or both speakers. Desktop captions are off by default and initially select your speech with source and translation. These preferences are saved immediately and apply without restarting recognition or changing audio output. They are independent of the main window's bilingual preference. Missing text waits for the matching sentence rather than showing text from a previous sentence.

**最大对话轮次** sets the number of recent turns to show per speaker, from 1 to 5. The default is 1. A source utterance and its translation count as one turn. With Qwen duplex, choosing both speakers and setting the limit to 3 shows up to 3 turns from each person. Each column updates independently when the speakers overlap. Raising the limit immediately reveals any recent turns still available.

You can set the font family, size (16–64px), color, bold, italic and horizontal alignment for each speaker. For example, use 24px left-aligned white text for yourself and 36px right-aligned yellow text for the other person. The style applies to both the source and translation from that speaker. Mixed audio uses your style. The two speakers share the same text opacity (20–100%). The window previews font size and color as you adjust them and saves the selection on confirmation. If the text exceeds the available space, unlock the window to scroll in a column or drag an edge to make it larger. The app font size in Display settings applies to the main window.

Hover over desktop captions and click **锁定** (Lock), or enable **锁定桌面字幕（鼠标穿透）** in settings. The entire native window then ignores mouse input, so clicks, scrolling and drags reach the app underneath. Moving, resizing and hover controls are disabled while captions keep updating. Unlock through the main window's **更多 → 解锁桌面字幕** (More → Unlock desktop captions) or **设置 → 显示设置** (Settings → Display). The main window always retains an unlock control. Lock state is saved and restored when captions reopen or the app restarts.

Qwen duplex mode identifies each side from its separate audio stream. Its captions-only mode captures only the other person. Other live engines treat microphone input as you and system audio as the other person; when capturing both inputs together, select both speakers because the mixed stream cannot reliably identify the audio source. Desktop captions reuse existing recognition results and do not start an additional capture or translation session. Clearing the main transcript clears desktop captions; Pause and Stop keep the recent conversation visible.

Live translation reconnects automatically after temporary network failures or a server closing the session, with up to three retries for consecutive failures. Qwen restores only the affected direction while the other direction keeps working. OpenAI reconnects without restarting audio capture. If a Soniox session rotation fails while its original connection remains usable, the app keeps that connection.

If capture or session failure pauses the entire translation, the app releases the devices, waits three seconds and tries once to resume the same session. Select **取消恢复** (Cancel recovery) during the wait to stay paused. If it fails again, you can restart manually after checking the error. After 60 seconds of continuous connection, a future interruption can trigger another automatic attempt. Invalid credentials, insufficient balance and denied permissions require attention before restarting.

After you pause or stop manually, translation stays idle until you start it again. Opening Settings, Read or Audio File cancels pending recovery. Browsing session history lets it continue in the background. Your existing captions stay in the session. Translation resumes with new audio. Audio missed during the interruption cannot be recovered. Silence alone does not trigger recovery.

Automated checks cover interleaved speaker updates, late source text, changes to the turn limit and saving each speaker’s style independently. Recognition quality for overlapping speech still needs verification with live meeting audio.

Qwen references: [client events and default ASR](https://help.aliyun.com/zh/model-studio/live-translator-client-events), [server transcription and translation events](https://help.aliyun.com/zh/model-studio/live-translator-server-events).
