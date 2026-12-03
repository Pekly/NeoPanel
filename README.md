# NeoPanel

A lightweight Minecraft server panel written in Go. One binary runs the web dashboard, API, SFTP server and process supervisor, with SQLite for storage. No Docker, PHP, Redis or MariaDB.

I built it because Pterodactyl was more than I needed to run a few Minecraft servers. It covers the day-to-day stuff and skips the rest.

## What it does

- Live console over WebSocket, with command history and CPU/memory/network charts
- File manager: in-browser editor, uploads, zip/tar.gz archive and extract
- Built-in SFTP server (port 2022), jailed to each server's directory
- Server engines: Paper, Purpur, Folia, Vanilla, Fabric, Forge, NeoForge, Velocity, Waterfall, BungeeCord and a few others
- Java version manager (8, 17, 21, 25) that picks a runtime per Minecraft version
- Plugin and mod search/install through Modrinth
- Backups, port allocations, player management (op, kick, ban, whitelist)
- Subusers: give other people access to a specific server with per-server permissions
- Multiple nodes: run the same binary in `--node` mode on another machine and manage it from one panel
- Themes, branding options and a small JS mod API for custom pages and widgets

## What it doesn't do

- No Docker or generic game "eggs". It runs Java processes directly on the host.
- No hosted MySQL/MariaDB. Per-server databases are SQLite.
- No built-in billing. You can link an external storefront into the sidebar.

## Install

Tested on Ubuntu 24.04. Read `install.sh` before running it, since it installs packages, sets up a systemd service and changes firewall rules.

```
curl -sSL https://raw.githubusercontent.com/Pekly/NeoPanel/main/install.sh | sudo bash
```

Non-interactive:

```
curl -sSL https://raw.githubusercontent.com/Pekly/NeoPanel/main/install.sh | sudo bash -s -- \
  --install --domain panel.example.com --email you@example.com -y
```

### Adding a node

1. On the master panel, create an admin API key:
   ```
   sudo neopanel api-key create --name "node-01"
   ```
2. On the new machine:
   ```
   curl -sSL https://raw.githubusercontent.com/Pekly/NeoPanel/main/install.sh | sudo bash -s -- \
     --node --master https://panel.example.com --api-key neo_xxx --name node-01
   ```

## Build from source

Needs Go 1.22+.

```
git clone https://github.com/Pekly/NeoPanel.git
cd NeoPanel
make build    # outputs ./bin/neopanel
make run
```

## Config

Lives at `/etc/neopanel/config.yaml`. See `config.example.yaml` for all options.

## CLI

```
sudo neopanel-update                 # update from GitHub
sudo neopanel api-key create|list|delete
sudo neopanel node list|test|remove
journalctl -u neopanel -f            # logs
```

## Mods

Drop a folder with `manifest.json`, `mod.js` and optionally `mod.css` into `<data_dir>/mods/`, or edit mods live under Admin > Mods. Add `?safemode=1` to any URL to load the panel with mods disabled.

## Status

Early and changing a lot. Expect rough edges and breaking changes. Issues and PRs welcome.

## License

MIT
