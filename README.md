# Gemini Extension (Gemini Folder & Usage Helper)

An all-in-one Chrome extension for Google Gemini: organize conversations into folders, track usage in real time, export chats instantly, and control the chat layout.

## Key Features

### Conversation folders with Chrome Sync

Organize Gemini conversations into folders by topic (work, study, projects, etc.). Folder structure syncs automatically through your Chrome account, so it stays consistent across machines.

### Real-time usage tracker (floating widget)

A draggable floating capsule shows your plan, current usage, weekly limit, and time until reset. It refreshes automatically when you send a prompt or click the refresh button.

### Instant export

Export any answer as a clean Markdown (`.md`) file, or download the full conversation as structured JSON (timestamps, prompts, and responses). The export capsule adapts its style automatically to light or dark mode.

### Theme sync and chat width control

Choose System, Dark, or Light mode; the setting applies instantly to both the extension popup and the Gemini page. A width slider (750px to full width) lets you widen or narrow the chat column without triggering Gemini's virtual-scroll bugs.

## Screenshots

| Folder management and usage tracker  |         Conversation export          |
| :----------------------------------: | :----------------------------------: |
| ![App screenshot 1](images/app1.png) | ![App screenshot 2](images/app2.png) |

## Installation

Load the extension unpacked in developer mode:

1. Download the latest `gemini-extension.zip` from [GitHub Releases](https://github.com/dongqdev/gemini-extension/releases) and unzip it, or clone the repo:
   ```bash
   git clone https://github.com/dongqdev/gemini-extension.git
   ```
2. Open Chrome and go to `chrome://extensions/`.
3. Enable **Developer mode** in the top right.
4. Click **Load unpacked** and select this project directory.
5. Visit [gemini.google.com](https://gemini.google.com/) and the extension will be active.

## Tech Stack

- Platform: Chrome Extension Manifest V3
- Frontend: Vanilla HTML5, modern CSS3 (CSS variables, dynamic brightness detection), JavaScript (ES6+)
- Libraries: TurndownService (Markdown conversion), Chrome Storage Sync API
- Architecture: content scripts, background service worker, Chrome messaging bus

## License

This project is licensed under the MIT License.
