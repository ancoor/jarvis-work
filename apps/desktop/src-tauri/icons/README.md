# Icons

The app icons (32x32.png, 128x128.png, icon.png, icon.ico for Windows, icon.icns for macOS and the Store logos) are committed, so a fresh
clone builds on Windows and on a Mac without any extra step. They are a placeholder (a "J" on the dark brand colour). To replace them,
generate a new set from a 1024x1024 PNG:

    pnpm --filter @jarvis/desktop tauri icon path/to/logo.png

The android/ and ios/ folders that command also writes are not committed (JARVIS has no mobile app).
