<p align="center">
  <img src="https://readme.sqnori.com/hero/steam.webp" width="176" alt="Steam cortico-world-steam" />
</p>

<h1 align="center">Steam · cortico-world-steam</h1>

<p align="center">
  A <strong>Windows Steam companion World extension</strong> for Cortico / Coopanion: zero-config local game tracking, play sessions, utility filtering, and rare achievements, with auto-gated toolset tiers (<code>auto</code> / <code>minimal</code> / <code>full</code>) for lean token budgets plus optional pure-HTTPS account sync and local Millennium DM bridge.
</p>

<p align="center">
  <a href="./README.md">简体中文</a> ｜ English
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/badge?label=Cortico&amp;value=World%20API%20v6&amp;tone=lavender&amp;mode=dark" />
    <img src="https://readme.sqnori.com/svg/badge?label=Cortico&amp;value=World%20API%20v6&amp;tone=lavender&amp;mode=light" alt="Cortico World API v6" />
  </picture>
  <a href="https://www.npmjs.com/package/cortico-world-steam">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/npm/cortico-world-steam?mode=dark" />
      <img src="https://readme.sqnori.com/svg/npm/cortico-world-steam?mode=light" alt="npm version" />
    </picture>
  </a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/badge?label=License&amp;value=MIT&amp;tone=sky&amp;mode=dark" />
    <img src="https://readme.sqnori.com/svg/badge?label=License&amp;value=MIT&amp;tone=sky&amp;mode=light" alt="License MIT" />
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/badge?label=Platform&amp;value=Win32%20%C2%B7%20Node%20%3E%3D22&amp;tone=mint&amp;mode=dark" />
    <img src="https://readme.sqnori.com/svg/badge?label=Platform&amp;value=Win32%20%C2%B7%20Node%20%3E%3D22&amp;tone=mint&amp;mode=light" alt="Windows Node >= 22" />
  </picture>
</p>

> **Cortico Layer & Tags**: `kind = "world"` · `api = 6` · Tags: `game`, `internet`, `external-setup`, `sensitive-data`
>
> **Related Files**: [Changelog](CHANGELOG.md) ｜ [Assets Copyright Notice](ASSETS_LICENSE.md) ｜ [Self-Description](describe.json) ｜ [Development Guide](docs/DEVELOPMENT.md)

---

<!-- UNNORI-GALLERY:START -->
<p align="center">
  <img src="https://img.sqnori.com/readme/screenshots/steam/01-cover-en.webp" width="840" alt="Steam Cover" />
</p>
<!-- UNNORI-GALLERY:END -->

## ✨ Highlights

- **Auto-Gated Toolset & 3-Tier Fallback**: Defaults to `auto`, keeping 10 core tools active while automatically registering or hiding `steam_screenshots`, `steam_friends`, `steam_chat_send`, and `steam_chat_history` based on their privacy switches. Choose `minimal` to expose only `steam_now` (**-88.5%** total context overhead), or `full` as a fallback to register all 14 tools unconditionally.
- **3-Way Live Presence & Play Sessions**: Combines Windows registry `RunningAppID`, running executables inside Steam library folders, and visible main window handles into an honest `verdict` (`confirmed` / `likely` / `stale` / `outside` / `idle`), avoiding stale post-exit false positives. Built-in filtering skips OBS, Wallpaper Engine, Lossless Scaling, and similar utilities while persisting local play sessions.
- **Rare Achievements, Backlog & Deal Watch**: Reads local `librarycache` achievement caches with global rarity percentages offline; converges `steam_pick` to just 2 arguments (`mode`, `count`); queries regional Steam prices and optional ITAD historical lows with background wishlist/watchlist deal monitoring.
- **Zero-Conflict Pure-HTTPS Sync**: Uses `steam-session` (`WebBrowser`) mobile QR login to obtain web `access_token` without opening any CM WebSocket—never kicking PC Steam Friends & Chat offline. Opt in to Rich Presence, friend remarks with pinned squad mates, private wishlists, new license alerts, community notifications, and incoming DMs.
- **3-Tab Isolated WebUI & Two-Layer i18n**: Host-first light-blend styling adapts cleanly to Cortico / Coopanion themes using 19 local Phosphor Duotone SVGs and content-hashed bundles (`dist/webui-<hash>.js/.css`). Ships full Simplified Chinese + English locales plus persistent `<dataDir>/steam/locales/<lang>.json` user overrides.

---

## 🚀 30-Second Quick Start

1. **Install from Extension Market (Recommended)**: Open **World extensions → Extension market** in Cortico / Coopanion WebUI, install **`cortico-world-steam`** (Windows / `win32`, Node.js `>= 22`), restart the host, and enable Steam.
2. **Zero-Config Local Mode**: Automatically detects your Steam directory and active login for live games, play sessions, rare achievements, and library rankings. If you only want Coo to know what game you just launched, set **Config → Toolset tier** to **`minimal`**.
3. **Local Development Setup**:

```bash
pnpm install
pnpm run verify
```

> **Proxy Tip**: Game boosters typically accelerate only the Steam client rather than system proxy traffic. Local reading still works without a proxy; for store prices, ITAD historical lows, QR login, or friend sync, set an HTTP / SOCKS5 proxy in the **Proxy & Read-only Keys** tab and click **Test**.

---

## 📖 How It Works

### 1. Toolset Tiers & Measured Token Savings

> <img src="https://img.sqnori.com/stickers/Nori_idea.webp" width="58" align="left" alt="Nori lightbulb idea" />
> <strong>Keep context lean for real conversation</strong>: v1.2.0 trims <code>ENV_PROMPT.md</code> to an objective 11-line skeleton with progressive capability disclosure, converges <code>steam_pick</code> to 2 arguments, and lets Cortico’s native <code>modulePrefixDrift()</code> swap the tool list cleanly on prefix reload without busting mid-session KV cache.<br clear="left" />

| Toolset Tier (`worlds.steam.toolset`) | Active Tools | `ENV_PROMPT` (est. tok) | Tool Schemas (chars / est. tok) | Total (est. tok) | Best For |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`minimal`** | **1** (`steam_now` only) | 215 | 167 chars / **58** | **273** (**-88.5%** vs 1.1.1) | Lightweight companion knowing only your live game & launch/quit events |
| **`auto` (default)** | **10–14** (10 by default) | 215 | 2,831 chars / **931** | **1,146** (**-51.9%** vs 1.1.1) | Everyday use: privacy/chat tools appear only when their switches are enabled |
| **`full` (fallback)** | **14** (all tools) | 215 | 4,173 chars / **1,372** | **1,587** (**-33.4%** vs 1.1.1) | Fixed full tool table fallback (disabled modules still blocked in handlers) |

### 2. Three Risk-Isolated WebUI Tabs

| Tab | When to Use | What It Manages |
| :--- | :--- | :--- |
| **Proxy & Read-only Keys** | No Steam login needed | Network proxy (`auto` / `direct` / manual HTTP & SOCKS5 + connectivity test), optional Steam Web API key, and optional ITAD key (stored in `.env` only) |
| **Account Login** | High-risk opt-in isolation | Pure-HTTPS mobile QR login (zero CM socket), optional **Millennium local DM bridge plugin** detection & one-click install/uninstall, plus read-only toolset & privacy overview |
| **Squad & Chat** | Unlocked after login | Searchable, filterable friends matrix (remarks shown as `Name(Nickname)` with Rich Presence) to toggle squad radar friends and private chat allowlist |

### 3. Optional Local DM Delivery: Millennium Bridge Plugin

> <img src="https://img.sqnori.com/stickers/Nori_peek.webp" width="58" align="left" alt="Nori peeking" />
> <strong>Zero desktop conflict & decoupled permissions</strong>: Steam does not expose a pure-HTTPS DM send endpoint. If your PC Steam already runs Millennium (Lua VM edition), you can install the companion <code>cortico-steam-bridge</code> plugin from the Account Login tab to reuse desktop Steam’s active session; without it, <code>steam_chat_send</code> gracefully falls back to drafts, and actual sending always stays gated by <code>friendChatMode</code> and your allowlist.<br clear="left" />

---

## 🛡️ Privacy & Security Boundaries

> <img src="https://img.sqnori.com/stickers/Nori_plead.webp" width="58" align="left" alt="Nori reminder" />
> <strong>Sensitive capabilities stay OFF by default, and secrets never enter <code>config.json</code></strong>: local screenshot reading, friends lookup, Web API sync, community notifications, and friend private chat are all disabled by default with warning badges. All API keys and <code>STEAM_REFRESH_TOKEN</code> are atomically written to deployment <code>.env</code> via <code>storeSecret</code>.<br clear="left" />

| Channel / Data | Default | Scope & Safeguards |
| :--- | :---: | :--- |
| Local game & achievement reads | Enabled (local) | Read-only access to registry, processes, `.acf`, `localconfig.vdf`, and `librarycache`; never edits Steam files or reads `AccountName` |
| Local screenshots (`screenshotReachOut`) | **OFF** | No folder watching and `steam_screenshots` stays hidden in `auto` mode; when enabled, respects model MIME capabilities and a 12 MB cap |
| Friends & remarks (`friendsEnabled`) | **OFF** | Governs both logged-in Web API and public API key paths; squad alerts observe only public non-invisible transitions (15-min cooldown) |
| Friend private chat (`friendChatMode`) | **`off`** | `relay` enforces a draft + cross-round `confirm_token` gate; `steam_chat_send` sets `barrierAfter: true` and verifies known friends + allowlist |
| Millennium local bridge | **Not installed** | Written only when you click Install; listens strictly on `127.0.0.1:0` with a per-launch 256-bit Bearer token and rejects browser `Origin` headers |
| Local cache & user locales | `<dataDir>` isolated | Price/session/watchlist/legacy caches are declared via `StoragePart` for safe cleanup without touching `<dataDir>/steam/locales/` |

---

## 🧩 Cortico Contract, Tags & Philosophy

- **Contract & Self-Description**: `cortico.kind = "world"`, `cortico.api = 6`, backed by a single-source event catalog (`src/events.ts`) and [describe.json](describe.json) (14 tools, 10 events, 1 compact 215-token env prompt), passing `pnpm check:extension` with zero failures and zero warnings. Strictly honors four-layer isolation without touching Bot Memory or sibling World configs.
- **Tags Rationale**:
  - `game`: Steam presence, achievements, sessions, and squad companion awareness.
  - `internet`: Optional Steam Storefront / Web API / ITAD lookups and HTTPS account sync.
  - `external-setup`: Historical lows need an ITAD key, account sync requires mobile QR login, and direct DM sending requires optional local Millennium setup.
  - `sensitive-data`: Game history, opt-in screenshots, friend statuses, and DMs enter model context when enabled.
- **Cortico Philosophy in Practice**:
  - **Designed for the Future**: `ENV_PROMPT.md` stays short and factual without scripting persona tone or pet names; toolset tiers and deep query tools let stronger models compose freely.
  - **Minimal Prior Intervention**: Every Steam event is an optional cue preserving silence by default; mechanical gates apply only to privacy boundaries and irreversible outbound messages (`confirm_token`, allowlist).
  - **Honest Epistemology**: Five-state `verdict` reports evidence strength accurately without upgrading stale registry keys, offline failures degrade to local facts with explicit notes, errors consistently return `{ text, failed: true }`, and third-party messages always enter as `origin: "external"`.

---

## ⚙️ Configuration

All settings live under `worlds.steam.*` across two groups (**Local & Basic** and **Privacy & Account**):

| Key | Default | Hot | Description |
| :--- | :--- | :---: | :--- |
| `toolset` | `"auto"` | ✅ (prefix reload) | `auto` (follow module switches) / `minimal` (`steam_now` only) / `full` (all 14 tools fallback) |
| `steamPath` / `steamId` | `""` | ✅ | Steam install directory & account ID; leave empty to auto-detect |
| `proxy` | `"auto"` | ✅ | `auto` (system proxy), `direct`, or manual `http://` / `socks5://` URL |
| `priceCountry` | `"CN"` | ✅ | ISO 3166-1 alpha-2 region code for Steam prices & ITAD historical lows |
| `ignoredApps` | `""` | ✅ | Extra utility AppIDs/names to ignore (OBS, Wallpaper Engine, Lossless Scaling built in) |
| `reachOut` / `pollSeconds` | `true` / `3` | ✅ / restart | Game launch/switch/quit events & local poll interval (1–30 s) |
| `achievementReachOut` / `achievementThreshold` | `true` / `35` | ✅ | Rare achievement events & global completion threshold (1–100%) |
| `dealWatchEnabled` / `dealCheckHours` | `true` / `6` | ✅ | Background wishlist & watchlist discount check & interval (1–24 h) |
| `screenshotReachOut` | **`false`** | ✅ | Privacy switch: watch/attach local screenshots & enable `steam_screenshots` in `auto` mode |
| `friendsEnabled` | **`false`** | ✅ | Privacy switch: read friends status/remarks & enable `steam_friends` in `auto` mode |
| `cmEnabled` | **`false`** | ✅ | Master switch for pure-HTTPS Steam Web API sync (requires QR login) |
| `friendChatMode` / `friendChatTrigger` / `friendChatDebounceSeconds` | **`"off"`** / `"debounce"` / `3` | ✅ | DM mode (`off`/`relay`/`auto`), delivery trigger, burst merge window; enables chat tools in `auto` mode when active |
| `communityNotify` | **`false`** | ✅ | Privacy switch: Steam gifts, friend requests, item drops, and comments |

---

## 🧰 Tools, Events & Local Verification

<details>
<summary>📋 View all 14 tools (with tier gating), 10 events, and local verification commands</summary>

### Exposed Tools (14 · unified `steam_` prefix)

| Tool | Access | `minimal` | `auto` (default) | `full` | Purpose |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `steam_now` | Read | ✅ | ✅ | ✅ | Current game, session duration, Rich Presence, total playtime, achievements, and `verdict` |
| `steam_profile` | Read | ❌ | ✅ | ✅ | Steam display name, SteamID64, online state, and visibility |
| `steam_playtime` | Read | ❌ | ✅ | ✅ | Specific game playtime or top-played rankings (filters utilities) |
| `steam_library` | Read | ❌ | ✅ | ✅ | Library list (`installed` / `played` / `untouched` / `all`) |
| `steam_pick` | Read | ❌ | ✅ | ✅ | Backlog randomizer converged to 2 arguments (`mode`, `count`) |
| `steam_achievements` | Read | ❌ | ✅ | ✅ | Achievement overview, per-game progress, and missing items sorted by rarity |
| `steam_recent` | Read | ❌ | ✅ | ✅ | Last 2 weeks playtime summary & recent local play sessions |
| `steam_price` | Read | ❌ | ✅ | ✅ | Regional Steam price, discount, and ITAD historical low |
| `steam_wishlist` | Read/Act | ❌ | ✅ | ✅ | Inspect/edit Steam wishlist, manage deal watchlist, and check active deals |
| `steam_status` | Read | ❌ | ✅ | ✅ | Steam path, account, login, bridge, proxy, toolset tier, and privacy flags |
| `steam_screenshots` | Read | ❌ | Follows `screenshotReachOut` | ✅ | List local screenshots; `view=true` attaches latest image |
| `steam_friends` | Read | ❌ | Follows `friendsEnabled` | ✅ | Online/in-game friends & remarks (squad mates pinned) |
| `steam_chat_history` | Read | ❌ | Follows `friendChatMode ≠ off` | ✅ | Recent DM history with a known friend (allowlist enforced) |
| `steam_chat_send` | Speak | ❌ | Follows `friendChatMode ≠ off` | ✅ | Draft or send DM via local Millennium bridge (`relay` requires cross-round `confirm_token`) |

### Pushed Events (10 · single-source `src/events.ts`)

| Event Type | Origin | Default Trigger | When Emitted |
| :--- | :---: | :---: | :--- |
| `steam.activity` | `internal` | `flush` | Game started, switched, or quit (with session duration & unlocked achievements) |
| `steam.achievement` | `internal` | `flush` | Unlocked rare achievements below the rarity threshold |
| `steam.screenshot` | `internal` | `flush` | New local screenshot detected (attaches image when `screenshotReachOut` is enabled) |
| `steam.purchase` | `internal` | `flush` | Newly added Steam game licenses detected |
| `steam.deal` | `internal` | `flush` | Wishlist or watched game hit a sale, historical low, or target price |
| `steam.chat_state` | `internal` | `piggyback` | Internal snapshot when DM mode, allowlist, or bridge state changes (`tags: ['snapshot']`) |
| `steam.partner_message` | `internal` | `piggyback` | User’s own manual Steam client message to an allowlisted friend (assistant echoes excluded) |
| `steam.squad` | `external` | `flush` | Watched squad mate publicly came online or started a game |
| `steam.message` | `external` | `debounce` | Incoming Steam friend DM (3 s burst merge by default; configurable trigger) |
| `steam.notification` | `external` | `debounce` | Steam community notifications (gifts, friend requests, item drops, comments) |

### Local Verification Commands

```bash
pnpm run verify
pnpm --dir <CorticoDir> describe:extension <AbsoluteExtensionDir>
pnpm --dir <CorticoDir> check:extension <AbsoluteExtensionDir>
```

</details>

<!-- 1. Adaptive four-point star divider -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/divider?mode=dark" />
    <img src="https://readme.sqnori.com/svg/divider?mode=light" alt="divider" width="100%" />
  </picture>
</p>

<!-- 2. Unnori Suite live cloud card -->
<details>
<summary>✨ Unnori’s Cortico Extension Suite (Unnori Suite)</summary>

<!-- UNNORI-SUITE-EN:START -->
<p align="center">
  <a href="https://readme.sqnori.com/suite?lang=en&amp;from=cortico-world-steam">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/suite?current=cortico-world-steam&amp;mode=dark&amp;lang=en" />
      <img src="https://readme.sqnori.com/svg/suite?current=cortico-world-steam&amp;mode=light&amp;lang=en" alt="Unnori's Cortico Extension Suite (Live Directory)" width="100%" />
    </picture>
  </a>
</p>
<p align="center"><sub>Live cloud directory — click the card above to open clickable GitHub &amp; npm links at <a href="https://readme.sqnori.com/suite?lang=en&amp;from=cortico-world-steam">readme.sqnori.com/suite</a>.</sub></p>
<!-- UNNORI-SUITE-EN:END -->

</details>

<!-- 3. Bespoke bilingual Cat Note card -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/note/@steam?mode=dark&amp;lang=en" />
    <img src="https://readme.sqnori.com/note/@steam?mode=light&amp;lang=en" alt="Cat Note" />
  </picture>
</p>

<!-- 4. Custom OC visit counter -->
<p align="center">
  <img src="https://counter.sqnori.com/@Unnori.cortico-world-steam?length=5&amp;height=112&amp;gap=2&amp;hd=1" alt="Visits" />
</p>

<!-- 5. Collapsible Tip & Credits section -->
<!-- UNNORI-TIP-EN:START -->
<details>
<summary>☕ Buy the Cats a Milk Tea (Afdian, WeChat Tip &amp; Credits)</summary>

<p align="center">
  <em>"Support with a tip if you can, or just stop by and say hi—no pressure at all, wishing you good health!"</em><br/>
  <strong>Recommended for international users — Afdian:</strong> <a href="https://ifdian.net/a/nori-studio">ifdian.net/a/nori-studio</a> (supports custom amounts &amp; messages; ~6% platform fee, whereas WeChat Pay below has <strong>0% fee</strong>).
</p>

<p align="center">
  <img src="https://img.sqnori.com/2026/11/d2f19471e015c047bdeaf020ac6a3ea8.jpg" width="210" alt="WeChat Tip QR Code" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="https://img.sqnori.com/stickers/Nori_love.webp" width="196" alt="Nori Love Sticker (Artist: MihuaShi @十一飒)" />
</p>

<p align="center">
  <strong>WeChat Pay (0% platform fee, straight to personal wallet):</strong> supports custom amounts, <strong>anonymous tips</strong>, and optional messages.<br/>
  Want to be in the credits? Leave your preferred display name in the message — otherwise I'll keep you anonymous to respect your privacy.
</p>

<p align="center">
  <a href="https://readme.sqnori.com/sponsor?lang=en&amp;from=cortico-world-steam">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/credits?mode=dark&amp;lang=en" />
      <img src="https://readme.sqnori.com/svg/credits?mode=light&amp;lang=en" alt="Supporters &amp; Credits (Latest Only)" />
    </picture>
  </a>
</p>
<p align="center"><sub>Standalone sponsor &amp; full credits page: <a href="https://readme.sqnori.com/sponsor?lang=en&amp;from=cortico-world-steam">readme.sqnori.com/sponsor</a></sub></p>

<p align="center">
  <sub>
    Sticker artist: MihuaShi <a href="https://www.mihuashi.com/profiles/368212">@十一飒</a> | Commissioner: @云纪 (Nori)<br/>
    Free for personal chat stickers; <strong>no AI training/generation, no claiming as your own OC, and no commercial use</strong>. See <a href="https://img.sqnori.com/stickers/LICENSE">stickers/LICENSE</a> &amp; <a href="./ASSETS_LICENSE.md">ASSETS_LICENSE.md</a>.
  </sub>
</p>

</details>
<!-- UNNORI-TIP-EN:END -->

<!-- 6. Closing sparkle + Tri-OC Crest + Layered Copyright -->
<p align="center">
  <img src="https://img.sqnori.com/stickers/Nori_sparkle.webp" width="56" align="middle" alt="Nori Sparkle" />
  &nbsp;If this extension makes your Steam sessions nicer, a Star or a short note in the tip box makes all three little ones happy!
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/crest?mode=dark&amp;lang=en" />
    <img src="https://readme.sqnori.com/svg/crest?mode=light&amp;lang=en" alt="Made with love by Nori, Yuni &amp; Gemini" />
  </picture>
</p>

<p align="center">
  <sub>
    Nori stickers (<code>Nori_*.webp</code>) by MihuaShi <a href="https://www.mihuashi.com/profiles/368212">@十一飒</a> (commissioned by @云纪; see <a href="https://img.sqnori.com/stickers/LICENSE">stickers/LICENSE</a>). Bundled UI icons from Phosphor Icons (MIT). Other decorative visuals are AI-generated (including fan-art adaptations); see <a href="./ASSETS_LICENSE.md">ASSETS_LICENSE.md</a>.
  </sub>
</p>
