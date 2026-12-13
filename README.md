# Cadence

Open-source desktop video editor built with Rust, Tauri v2, React, and WebGL2 for fast human and AI co-editing.

Every action in the GUI runs through a single typed command bus shared with a built-in AI Chat panel (Gemini, OpenAI, Claude, OpenRouter, and local Ollama), a live MCP server, local HTTP/WebSocket API, and CLI.

## Features

- **Human + AI Co-Editing**: Edit manually in the GUI, chat with your own AI model API directly inside Cadence, or connect external MCP clients (Claude Desktop, Cursor, Windsurf). Every edit is undoable with one-click **Undo AI** rollback.
- **Built-in AI Chat Panel**: Bring your own API key for Google Gemini, OpenAI, Anthropic Claude, OpenRouter, or local Ollama. The model executes live timeline tools (split, trim, silence removal, scene cuts, color grading, LUTs, transitions, text, and live frame inspection).
- **22 Live MCP Tools**: Includes `inspect_frame` (returns the WebGL2-composited frame as JPEG), `detect_silences`, `remove_silences`, `detect_scenes`, `detect_beats`, `set_clip_color`, `set_clip_transition`, `split_clip`, `trim_clip`, `remove_asset`, and `dispatch_batch`.
- **Fast Large-File Playback & Virtualized 60fps Timeline**: Handles both short clips and multi-hour movies smoothly via viewport-virtualized HTML5 Canvas rendering, HTTP 206 byte-range streaming, smart stream-copy remuxing, and instant 320px JPEG thumbnails.
- **Unified WebGL2 GPU Compositor (Preview = Export)**: The same GLSL 300 es shaders render both the live viewport and final MP4 export frames piped into FFmpeg alongside mixed multi-track AAC audio:
  - Transforms, easing keyframes, and GPU blend modes
  - 8 color grading controls + hardware `sampler3D` `.cube` 3D LUTs
  - Live YCbCr GPU Chroma Key with spill suppression
  - Feathered geometric SDF masks (`circle`, `rectangle`, `split`, `filmstrip`, `heart`)
  - 12 dual-texture GLSL transitions (`crossfade`, `directional_wipe`, `cross_zoom`, `swirl`, `glitch_displace`, `burn`, `cube_spin`, etc.)
  - 13 GPU shader effects (`bloom`, `halation`, `radial_blur`, `chromatic`, `rgb_glitch`, `vhs`, `crt`, `fisheye`, `prism`, `blur`, `vignette`, `grain`, `neon_edge`)
  - Kinetic typography (`pop`, `fade`, `slide_up`, `typewriter`, `word_bounce`, `karaoke_highlight`, `wave`, `glitch_text`, `cinematic_tracking`)

## Prerequisites

- **Node.js** 20+ and **pnpm** 9+
- **Rust** stable toolchain (`rustup`)
- **FFmpeg** and **FFprobe** available on your system `PATH`

## Getting Started

```bash
pnpm install
pnpm build
cargo test --workspace
```

Run in development mode:

```bash
pnpm tauri dev
```

Build the standalone native desktop binary:

```bash
pnpm build
cargo build -p acut-desktop --release
```

## Connecting External MCP Clients

While Cadence is running, its local server listens on `127.0.0.1:47890` (`/mcp`, `/ws`, `/api/*`). You can connect any stdio MCP client with:

```json
{
  "mcpServers": {
    "cadence": {
      "command": "acut-mcp",
      "env": {
        "ACUT_SERVER_URL": "http://127.0.0.1:47890/mcp"
      }
    }
  }
}
```

## License

MIT. See [LICENSE](LICENSE).
