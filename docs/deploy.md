# 云服务器部署指南

单机部署（ADR-0034）：服务监听回环地址，Caddy 终结 HTTPS，systemd 托管。样例见 `deploy/`。基于 Debian 13，替换 `luoli.example.com`；`sudo` 命令在服务器执行。

## 部署架构与目录结构

| 路径                          | 属主/权限  | 用途                                                                    |
| ----------------------------- | ---------- | ----------------------------------------------------------------------- |
| `/srv/luoli/repo.git`         | deploy     | Git 裸仓库，推送触发 `post-receive`                                     |
| `/srv/luoli/releases/`        | deploy     | 版本目录（代码/依赖/构建产物），留 3 版                                 |
| `/srv/luoli/releases/current` | deploy     | 当前版本符号链接                                                        |
| `/srv/luoli/app`              | root       | 指向 `releases/current`（运行目录）                                     |
| `/srv/luoli/data/`            | luoli，700 | DB、配置、`prompts/`、`plugins/`、`files/`、`worker-files/`、人设、凭据 |
| `/srv/luoli/logs/`            | luoli，700 | `luoli.log`（JSON Lines）                                               |
| `/srv/luoli/backups/`         | luoli，700 | 每日备份，留 7 天                                                       |
| `/srv/luoli/.env`             | luoli，600 | 环境变量与密钥                                                          |

专用用户：`luoli`（禁登录，跑服务与备份，独占 data/logs/`.env`）；`deploy`（`git-shell`，无权读 data，sudoers 仅放行备份与重启）。**信任边界**：推送代码以 `luoli` 运行，等同拥有全量数据与 `.env`，其 SSH 密钥须按管理账号保管。版本目录以符号链接复用 `data`/`logs`/`.env`，构建成功后再切换重启，失败不影响线上。

## 1. 服务器选型与初始化

推荐**非中国大陆**、**Debian 13**、**2C 4GB / 40GB**（直连 Telegram/模型/r.jina.ai/GitHub、免备案，满足常驻/渲染/构建内存）。

- **bwrap 沙箱**：Debian 13 默认允许非特权 userns。Ubuntu 24.04+ 受 AppArmor 限制导致渲染不可用（抓取正常）；须单独放行 `bwrap`（未实测；不推荐 `sysctl kernel.apparmor_restrict_unprivileged_userns=0`）：

  ```sh
  sudo tee /etc/apparmor.d/luoli-bwrap <<'EOF'
  abi <abi/4.0>,
  include <tunables/global>

  profile luoli-bwrap /usr/bin/bwrap flags=(unconfined) {
    userns,
  }
  EOF
  sudo apparmor_parser -r /etc/apparmor.d/luoli-bwrap
  ```

  部署后在面板「工具与服务 → 浏览器渲染」确认显示 obscura 版本。

- **加固**：禁 SSH 密码登录，装 `unattended-upgrades`，防火墙仅开 22/80/443。

## 2. 安装运行环境与依赖

### 系统依赖包

无需 `sqlite3`（备份用 Node 内置 SQLite）；`sysctl` 预期输出 `1`：

```sh
sudo apt update
sudo apt install -y git curl xz-utils gnupg ca-certificates bubblewrap slirp4netns
sysctl kernel.unprivileged_userns_clone
```

### Node

用官方包（≥22.19，见 `package.json` `engines`，建议同主版本；systemd 硬编码 `/usr/local/bin/node`，升级后重启 `luoli`）：

```sh
NODE=v26.15.0
cd /tmp
curl -fsSLO https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz
curl -fsSLO https://nodejs.org/dist/$NODE/SHASUMS256.txt
sha256sum -c --ignore-missing SHASUMS256.txt
sudo tar -xJf node-$NODE-linux-x64.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
  --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md
node --version
```

**`--no-same-owner` 不可省略**，防保留 uid 1000 使 `/usr/local/bin` 可被普通用户写入；解包后 `ls -ld /usr/local/bin` 确认属 `root`。

### pnpm

与 `package.json` `packageManager` 一致：

```sh
sudo npm install -g pnpm@12.15.0
pnpm --version
```

### obscura（浏览器渲染）

版本须与开发机一致（ARM 用 `aarch64` 包）；**须装在 `/usr` 下**（沙箱只读挂载 `/usr`，否则找不到 `obscura-worker`）：

```sh
V=v0.2.9
cd /tmp
curl -fsSLO https://github.com/h4ckf0r0day/obscura/releases/download/$V/obscura-x86_64-linux.tar.gz
curl -fsSLO https://github.com/h4ckf0r0day/obscura/releases/download/$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
tar -xzf obscura-x86_64-linux.tar.gz
sudo install -m 755 obscura obscura-worker /usr/local/bin/
obscura --version
```

### Caddy

```sh
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg
sudo chmod o+r /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

## 3. 创建用户、目录与部署配置

### 创建用户与目录

`/srv/luoli` 属 `root`，`deploy` 仅可写 `repo.git` 与 `releases/`：

```sh
sudo useradd --system --home-dir /srv/luoli --no-create-home --shell /usr/sbin/nologin luoli
sudo useradd --create-home --shell /usr/bin/git-shell deploy

sudo mkdir -p /srv/luoli/data /srv/luoli/logs /srv/luoli/backups /srv/luoli/releases /srv/luoli/repo.git
sudo chown luoli:luoli /srv/luoli/data /srv/luoli/logs /srv/luoli/backups
sudo chmod 700 /srv/luoli/data /srv/luoli/logs /srv/luoli/backups
sudo chown deploy:deploy /srv/luoli/releases /srv/luoli/repo.git
sudo ln -s releases/current /srv/luoli/app
```

### 配置部署 SSH 密钥

开发机上传（无密钥先 `ssh-keygen -t ed25519`）：

```sh
scp ~/.ssh/id_ed25519.pub 管理账号@luoli.example.com:/tmp/deploy.pub
```

服务器安装：

```sh
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
sudo install -m 600 -o deploy -g deploy /tmp/deploy.pub /home/deploy/.ssh/authorized_keys
```

### 安装部署配置文件

开发机上传 `deploy/`：

```sh
scp -r deploy 管理账号@luoli.example.com:/tmp/luoli-deploy
```

服务器安装（`visudo` 内容见 `deploy/sudoers` 末尾）：

```sh
cd /tmp/luoli-deploy
sudo -u deploy git init --bare /srv/luoli/repo.git
sudo install -m 755 -o deploy -g deploy post-receive /srv/luoli/repo.git/hooks/post-receive
sudo install -m 644 luoli.service luoli-backup.service luoli-backup.timer /etc/systemd/system/
sudo install -m 755 luoli /usr/local/bin/luoli
sudo visudo -f /etc/sudoers.d/luoli-deploy
sudo systemctl daemon-reload
sudo systemctl enable luoli.service
sudo systemctl enable --now luoli-backup.timer
```

- **部署分支**：默认 `refactor`（改 `post-receive` 顶部 `branch=`）。
- **元数据拦截**：`luoli.service` 设 `IPAddressDeny=169.254.0.0/16 fe80::/10` 防沙箱突破窃取云凭据。若 `/etc/resolv.conf` `nameserver` 为 `169.254.*`，须先切至 `systemd-resolved`（`127.0.0.53`）免断 DNS；按需追加阿里云 `100.100.100.200/32`、AWS IPv6 `fd00:ec2::254/128` 及 `10.0.0.0/8 172.16.0.0/12 192.168.0.0/16`（避开内网模型/代理），**禁拦 `127.0.0.0/8`**。
- **备份时区**：`luoli-backup.timer` 显式设 `OnCalendar=*-*-* 04:30 Asia/Singapore`（不随 UTC 变化），改后 `daemon-reload`。
- **运维入口**：`/usr/local/bin/luoli` 以 `luoli` 运行 `passwd`/`cli`/`requests`。此时**勿推送代码**，先完成第 4、5 步。

## 4. 迁移本地数据

1. **停服**：开发机 `Ctrl+C` 等「正在退出……」确保 `-wal` 合并。
2. **打包**（`umask 077`，传用户家目录勿用 `/tmp`，用后即删）：纳入 `LUOLI_PROMPT` 人设与所有 `*_FILE` 私钥（如 `QWEATHER_PRIVATE_KEY_FILE`，遗漏仅报 `ENOENT`；无则省略对应 `cp` 行）；排除 `cli-token`（启动重写）；保留各库（含 `*.db-wal`）、`settings.json`、`prompts/`、`plugins/`、`files/`、`worker-files/`。

   ```sh
   (
     umask 077
     cp 人设文件的路径 data/persona.md
     cp 私钥文件的路径 data/qweather-key.pem
     tar -C data -czf ~/luoli-data.tar.gz --exclude=cli-token .
     cp .env ~/luoli.env
   )
   scp ~/luoli-data.tar.gz ~/luoli.env 管理账号@luoli.example.com:
   rm ~/luoli-data.tar.gz ~/luoli.env
   ```

3. **解包与校验**（确认属主 `luoli`、`go` 无权限）：

   ```sh
   sudo tar -C /srv/luoli/data -xzf ~/luoli-data.tar.gz
   sudo chown -R luoli:luoli /srv/luoli/data
   sudo chmod -R go-rwx /srv/luoli/data
   sudo install -m 600 -o luoli -g luoli ~/luoli.env /srv/luoli/.env
   rm ~/luoli-data.tar.gz ~/luoli.env
   sudo ls -la /srv/luoli/data /srv/luoli/.env
   ```

4. **`sudoedit /srv/luoli/.env`**：改 `LUOLI_PROMPT=data/persona.md`；所有 `*_FILE` 指向 `data/` 下（**不进每日备份**，须另存）；设 `LUOLI_PUBLIC_URL=https://luoli.example.com`；移除开发机 `LUOLI_DB`/`LUOLI_FILES_DIR`；`LUOLI_WEB_PORT` 留空（7310），`LUOLI_WEB` 禁设 `off`。
5. **时区**：`sudo grep TIMEZONE /srv/luoli/data/settings.json`；若无则在 `.env` 补 `LUOLI_TIMEZONE`（如 `Asia/Singapore`），避免默认 UTC。
6. 删除开发机 `LUOLI_TELEGRAM_TOKEN`（见第 6 步）。

## 5. 配置域名、HTTPS 与首次启动

1. **DNS**：配 `A`（及 `AAAA`），**禁用 Cloudflare 代理**（见第 8 步）。
2. **Caddy**：`sudoedit /etc/caddy/Caddyfile` 参照 `deploy/Caddyfile` 填域名，重载并确认出现 `certificate obtained successfully`：

   ```sh
   sudo systemctl reload caddy
   sudo journalctl -u caddy -n 30
   ```

3. **首次部署**（开发机，末尾显示「洛璃：更新完成，核心服务运行中」）：

   ```sh
   git remote add luoli deploy@luoli.example.com:/srv/luoli/repo.git
   git push luoli refactor
   ```

4. 服务器运行 `luoli passwd`（≥12 位），登录后绑定通行密钥与「登录通知」。
5. 日志：

   ```sh
   sudo journalctl -u luoli -f
   sudo tail -f /srv/luoli/logs/luoli.log
   ```

## 6. Bot Token 单点消费约束

Telegram 禁同一 token 并发拉取。上线后删除开发机 `.env` 的 `LUOLI_TELEGRAM_TOKEN`，本地仅用面板与 CLI 调试。

## 7. 日常运维

### 版本更新

```sh
git push luoli refactor
```

- **失败不切换**：安装、构建或更新前备份失败即中止，线上版本不受影响；切换重启后 15 秒探活，失败见「版本回滚」。
- **串行与重跑**：连续推送排队（最长 10 分钟），仅部署最新提交。服务器重跑同一提交：

  ```sh
  cd /srv/luoli/repo.git
  sudo -u deploy -H sh -c 'git rev-parse refactor | sed "s|.*|0 & refs/heads/refactor|" | hooks/post-receive'
  ```

### 版本回滚

```sh
ls /srv/luoli/releases/*/.luoli-deployed
readlink /srv/luoli/releases/current
sudo -u deploy ln -sfn /srv/luoli/releases/旧的目录 /srv/luoli/releases/current.new
sudo -u deploy mv -T /srv/luoli/releases/current.new /srv/luoli/releases/current
sudo systemctl restart luoli
```

若库已迁移导致旧版本报库版本过高退出，须从 `backups/` 最新目录恢复。`requests.db`/`telegram.db` 未备份，若报版本过新，停服移走原库及 `-wal`/`-shm` 后重启重建。

### 定期备份

- **周期**：每日 04:30–05:00（时区见第 3 步）及更新前，存 `/srv/luoli/backups/<UTC>/`，留 7 天；**无异地容灾**。
- **纳入**：`luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`settings.json`、`prompts/`、`plugins/`、`LUOLI_PROMPT` 人设（缺则跳过）。
- **排除**：`requests.db`、`search.db`（可重建）、`telegram.db`、`files/`、`worker-files/`、`.env`、`*_FILE` 私钥。
- **体量/隐私**：`workers.db`（30 天过程，~100 KB/个，10 个/日约增量 30 MB/备份，隐私同 `luoli.db`）；`location.db`（30 天上报点、长期停留与地点，清空后备份仍留至 7 天清理）。
- **操作**：`sudo systemctl start luoli-backup.service`（**禁以 root 直跑脚本**，以免残留 root 属主文件导致服务无法开库）。查计划/结果：`systemctl list-timers luoli-backup.timer`、`sudo journalctl -u luoli-backup -n 20`。

### 备份恢复

先停服、**删 `-wal`/`-shm` 防残留 WAL 损坏新库**再覆盖（缺 `workers.db`/`location.db` 的旧备份须另删 data 下对应旧库以重建；按需恢复 `prompts/`、`plugins/`、人设）：

```sh
sudo systemctl stop luoli
B=/srv/luoli/backups/20261218-043000
D=/srv/luoli/data
sudo -u luoli rm -f $D/luoli.db-wal $D/luoli.db-shm $D/web.db-wal $D/web.db-shm $D/feeds.db-wal $D/feeds.db-shm $D/workers.db-wal $D/workers.db-shm $D/location.db-wal $D/location.db-shm
sudo -u luoli cp $B/luoli.db $B/web.db $B/feeds.db $B/workers.db $B/location.db $B/settings.json $D/
sudo -u luoli sh -c "rm -rf $D/prompts && cp -a $B/prompts $D/"
sudo -u luoli sh -c "rm -rf $D/plugins && cp -a $B/plugins $D/"
sudo -u luoli cp $B/persona.md $D/persona.md
sudo systemctl start luoli
```

启动后自动处理：`search.db` 与 `luoli.db` 对账重建；`telegram.db` 清孤立引用；`worker-files/` 缺文件报过期、孤立文件清理。

### 语义检索（可选）

部署 OpenAI 兼容向量服务（Ollama 纯 CPU 可用；Arch `pacman -S ollama`，其他见 https://ollama.com/download/linux）：

```sh
sudo systemctl enable --now ollama
ollama pull embeddinggemma-2:270m
curl -s http://127.0.0.1:11434/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2:270m","input":"你好"}' | head -c 200
```

在「设置 → 工具与服务 → 历史消息」填 `http://127.0.0.1:11434/v1` 与 `embeddinggemma-2:270m`，测试应用（换模型按模型卡改前缀）。后台建索引（1 万条 CPU 1–2 min）；冷启动慢 1–2s，超 5s 降级字面；改地址/模型/文档前缀全量重算；停机降级、恢复补算。

### 常用命令

重置密码 `luoli passwd`（强制全端登出，不发登录通知）；仅服务器可用 `luoli cli`、`luoli requests`。查看状态：

```sh
systemctl status luoli
sudo journalctl -u luoli -n 50
```

## 8. 禁用 Cloudflare 代理

DNS 须设为**仅解析（灰云）**，禁用代理（橙云）：

1. **100 秒超时**：长请求被中断。
2. **流式缓冲**：面板无法逐字输出。
3. **真实 IP 丢失**：影响限速与登录通知。

Caddy 已内置 HTTPS，无需叠加代理。
