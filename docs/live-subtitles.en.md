# Bilingual live captions

[中文](live-subtitles.md) · [English](live-subtitles.en.md) · [Documentation](README.en.md)

The current app interface is primarily Chinese. Chinese menu labels below identify the controls shown in the app.

Select **实时翻译** (Live translation) in the sidebar. Choose the engine, languages and audio source at the top, then select **开始翻译** (Start translation). To change engines or languages during a session, select **暂停** (Pause) first. Confirm language changes with **应用** (Apply), then select **继续翻译** (Resume) to keep adding to the same session.

Above the captions, select **双语对照** (source above translation), **仅译文** (translation only) or **分栏** (source on the left and translation on the right). Changes apply immediately without pausing the call or changing audio output.

The **双语字幕（原文＋译文）** checkbox in **设置 → 字幕显示** (Settings → Caption display) also controls source visibility. The app remembers whether to show the source across launches. Your choice of stacked or side-by-side layout lasts for the current run.

Source text and translations may arrive at different times. Qwen pairs them using the service's sentence IDs. If a translation arrives first, the app shows **等待原文…** (Waiting for source…) and fills in the source in the same segment when it arrives. It does not translate the result back to invent a source transcript. Qwen 3.8 transcription is enabled by default and does not require a separate ASR integration. The display preference also applies to Soniox, OpenAI and local mode whenever they return source text.

**复制字幕** (Copy captions) copies the source and translation held in the current caption view, even in translation-only mode. Clearing the screen leaves the saved session intact. [Audio-file translation](audio-file-translation.en.md) has independent display and export options.

## Desktop captions

Select **桌面字幕** (Desktop captions) at the bottom right of the live view to show recent conversation in a separate transparent, always-on-top window. You can also enable **显示桌面字幕** under **设置 → 字幕显示 → 桌面字幕**. For a shortcut to caption settings, open **更多选项 → 字幕样式与位置** (More options → Caption style and position) above the captions. Drag the captions to move the window or hover to reveal its close button. Closing the caption window turns the setting off.

Choose source only, translation only, or both, and your speech, the other person's speech, or both speakers. Desktop captions are off by default and initially select your speech with source and translation. These preferences are saved immediately and apply without restarting recognition or changing audio output. They are independent of the main window's bilingual preference. Missing text waits for the matching sentence rather than showing text from a previous sentence.

Under **显示与分栏** (Display and columns), choose how to group the captions. Select both speakers and both text types to see the full two-way conversation.

| Group by | Left column | Right column |
| --- | --- | --- |
| Speaker (default) | Your source and its translation | The other person's source and its translation |
| Viewer | Your source and the translation of the other person's speech | The other person's source and the translation of your speech |

**每人保留轮次** sets the number of recent turns per speaker, from 1 to 5, with a default of 1. A source utterance and its translation count as one turn. Switching the grouping immediately rearranges the available turns.

Under **文字样式** (Text style), select your source, your translation, the other person's source or their translation. Each has its own font family, size (16–64 px), color, alignment, bold, italic and shadow. For example, increase just the size of the other person's translation to make it easier to read. All four start with the same style on a fresh install. On upgrade, each inherits its speaker’s saved style. Styles follow the text when switching layouts. Mixed audio has its own column and uses your source and translation styles.

The shared text opacity ranges from 20% to 100%. The caption window previews font size and color as you adjust them. If the text exceeds the available space, unlock the window to scroll in a column or drag an edge to make it larger.

Under **锁定与鼠标** (Lock and mouse), enable **锁定桌面字幕（鼠标穿透）**, or hover over the captions and click **锁定** (Lock). Clicks, scrolling and drags then reach the app underneath. Enable **锁定时隐藏鼠标周围的字幕** to make the captions transparent in a circle around the pointer while locked. Moving the pointer away restores the text. The radius ranges from 24 to 240 px and defaults to 80 px. This option starts off.

Choose **更多选项 → 解锁桌面字幕** (More options → Unlock desktop captions) in the live view or clear the lock option in **设置 → 字幕显示** to move the captions again. The app saves grouping, styles, lock state and pointer preferences across launches.

Qwen duplex mode identifies each side from its separate audio stream. Its captions-only mode captures only the other person. Other live engines treat microphone input as you and system audio as the other person; when capturing both inputs together, select both speakers because the mixed stream cannot reliably identify the audio source. Desktop captions reuse existing recognition results and do not start an additional capture or translation session. Clearing the main transcript clears desktop captions; Pause and Stop keep the recent conversation visible.

## Pausing and reconnecting

Pausing stops capture and pauses the timer. To finish the current session, select **结束翻译** (End translation) while running or **结束** (End) while paused. The captions remain visible until you start a new session.

Live translation reconnects automatically after temporary network failures or a server closing the session, with up to three retries for consecutive failures. Qwen restores only the affected direction while the other direction keeps working. OpenAI reconnects without restarting audio capture. If a Soniox session rotation fails while its original connection remains usable, the app keeps that connection.

If capture or session failure pauses the entire translation, the app releases the devices, waits three seconds and tries once to resume the same session. Select **取消恢复** (Cancel recovery) during the wait to stay paused. If it fails again, you can restart manually after checking the error. After 60 seconds of continuous connection, a future interruption can trigger another automatic attempt. Invalid credentials, insufficient balance and denied permissions require attention before restarting.

Switching to **文本朗读** (Read aloud) or **音频翻译** (Audio translation) pauses live translation. Resume it manually when you return. Both views and Settings cancel pending recovery. Browsing **翻译记录** (Session history) lets translation and recovery continue in the background. Your existing captions stay in the session. Translation resumes with new audio. Audio missed during the interruption cannot be recovered. Silence alone does not trigger recovery.

Automated checks cover interleaved speaker updates, late source text, changes to the turn limit, both column layouts and saving the four text styles independently. Recognition quality for overlapping speech still needs verification with live meeting audio.

Qwen references: [client events and default ASR](https://help.aliyun.com/zh/model-studio/live-translator-client-events), [server transcription and translation events](https://help.aliyun.com/zh/model-studio/live-translator-server-events).
