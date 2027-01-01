# 云服务器部署指南

本文采用单机部署方案（ADR-0034）：核心服务监听回环地址，由 Caddy 终结 HTTPS，由 systemd 托管进程。配置样例位于 `deploy/`。以下操作基于 Debian 13，请将文中的 `luoli.example.com` 替换为实际域名；带有 `sudo` 的命令均在服务器上执行。

## 部署架构与目录结构

| 路径                          | 属主/权限  | 用途                                                                        |
| ----------------------------- | ---------- | --------------------------------------------------------------------------- |
| `/srv/luoli/repo.git`         | deploy     | Git 裸仓库，推送代码后触发 `post-receive`                                   |
| `/srv/luoli/releases/`        | deploy     | 版本目录（含代码、依赖与构建产物），保留最近 3 个版本                       |
| `/srv/luoli/releases/current` | deploy     | 指向当前运行版本的符号链接                                                  |
| `/srv/luoli/app`              | root       | 指向 `releases/current`（作为服务运行目录）                                 |
| `/srv/luoli/data/`            | luoli，700 | 数据库、配置、`prompts/`、`plugins/`、`files/`、`worker-files/`、人设与凭据 |
| `/srv/luoli/logs/`            | luoli，700 | `luoli.log`（JSON Lines 格式）                                              |
| `/srv/luoli/backups/`         | luoli，700 | 每日备份目录，保留 7 天                                                     |
| `/srv/luoli/.env`             | luoli，600 | 环境变量与密钥                                                              |

系统配置两个专用用户：`luoli`（禁止登录，负责运行核心服务与备份任务，独占 `data`、`logs` 与 `.env`）；`deploy`（shell 设为 `git-shell`，无权读取 `data`，sudoers 仅放行备份与重启操作）。**信任边界**：推送的代码会以 `luoli` 身份运行，等同于拥有全量数据与 `.env` 的访问权，因此 `deploy` 的 SSH 密钥必须按管理员账号标准妥善保管。各版本目录通过符号链接复用 `data`、`logs` 与 `.env`；仅在构建成功后才切换版本并重启，构建失败不会影响线上服务。

## 1. 服务器选型与初始化

推荐选择**非中国大陆**地域、**Debian 13** 系统、**2C 4GB / 40GB** 配置的服务器（可直接连接 Telegram、模型接口、`r.jina.ai` 与 GitHub 且免备案，同时满足常驻运行、浏览器渲染与构建所需的内存）。

- **bwrap 沙箱**：Debian 13 默认允许非特权 userns。Ubuntu 24.04 及以上版本受 AppArmor 限制，会导致浏览器渲染不可用（普通网页抓取仍可正常使用），需单独为 `bwrap` 放行权限（此配置未实测；不推荐使用 `sysctl kernel.apparmor_restrict_unprivileged_userns=0`）：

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

  部署完成后，请在面板的「工具与服务 → 浏览器渲染」中确认能够正常显示 obscura 版本号。

- **系统加固**：禁止 SSH 密码登录，安装 `unattended-upgrades`，防火墙仅开放 22、80 与 443 端口。

## 2. 安装运行环境与依赖

### 系统依赖包

无需安装 `sqlite3`（备份脚本使用 Node 内置 SQLite）；执行以下 `sysctl` 命令预期输出 `1`：

```sh
sudo apt update
sudo apt install -y git curl xz-utils gnupg ca-certificates bubblewrap slirp4netns
sysctl kernel.unprivileged_userns_clone
```

### Node

请使用官方安装包（版本需 ≥22.19，具体见 `package.json` 的 `engines` 字段，建议与开发机保持同一主版本；systemd 服务单元中硬编码了 `/usr/local/bin/node`，升级 Node 后须重启 `luoli` 服务）：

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

**`--no-same-owner` 参数不可省略**，以防止解包时保留 uid 1000 导致 `/usr/local/bin` 可被普通用户写入；解包完成后请执行 `ls -ld /usr/local/bin` 确认其属主为 `root`。

### pnpm

版本须与 `package.json` 中的 `packageManager` 字段保持一致：

```sh
sudo npm install -g pnpm@12.15.0
pnpm --version
```

### obscura（浏览器渲染）

版本须与开发机保持一致（ARM 架构请改用 `aarch64` 安装包）；**必须安装在 `/usr` 下**（沙箱仅以只读方式挂载 `/usr`，安装在其他位置会导致无法找到 `obscura-worker`）：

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

`/srv/luoli` 属主为 `root`，`deploy` 仅对 `repo.git` 与 `releases/` 拥有写权限：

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

在开发机上传公钥（如无密钥请先执行 `ssh-keygen -t ed25519`）：

```sh
scp ~/.ssh/id_ed25519.pub 管理账号@luoli.example.com:/tmp/deploy.pub
```

在服务器上安装公钥：

```sh
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
sudo install -m 600 -o deploy -g deploy /tmp/deploy.pub /home/deploy/.ssh/authorized_keys
```

### 安装部署配置文件

在开发机上传 `deploy/` 目录：

```sh
scp -r deploy 管理账号@luoli.example.com:/tmp/luoli-deploy
```

在服务器上安装配置（执行 `visudo` 时填入的内容见 `deploy/sudoers` 末尾）：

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

- **部署分支**：默认跟踪 `refactor` 分支（如需调整，修改 `post-receive` 顶部的 `branch=`）。
- **元数据拦截**：`luoli.service` 配置了 `IPAddressDeny=169.254.0.0/16 fe80::/10`，用于防止沙箱逃逸后窃取云元数据凭据。若 `/etc/resolv.conf` 中的 `nameserver` 属于 `169.254.*`，须先切换至 `systemd-resolved`（`127.0.0.53`），避免 DNS 解析中断；如有需要，可追加阿里云 `100.100.100.200/32`、AWS IPv6 `fd00:ec2::254/128` 以及内网网段 `10.0.0.0/8 172.16.0.0/12 192.168.0.0/16`（注意避开内网模型服务或代理地址），**严禁拦截 `127.0.0.0/8`**。
- **备份时区**：`luoli-backup.timer` 显式设置了 `OnCalendar=*-*-* 04:30 Asia/Singapore`（不随服务器 UTC 时区变化），修改后须执行 `daemon-reload`。
- **运维入口**：`/usr/local/bin/luoli` 以 `luoli` 用户身份运行 `passwd`、`cli` 与 `requests` 子命令。此时**请勿推送代码**，应先完成第 4、5 步的数据迁移与域名配置。

## 4. 迁移本地数据

1. **停止服务**：在开发机按 `Ctrl+C` 并等待输出「正在退出……」，确保 SQLite 的 `-wal` 文件完成合并。
2. **打包数据**（使用 `umask 077`，传输至用户家目录而非 `/tmp`，用毕立即删除）：打包时须纳入 `LUOLI_PROMPT` 指定的人设文件及所有 `*_FILE` 私钥文件（例如 `QWEATHER_PRIVATE_KEY_FILE`，若遗漏则启动时仅会报 `ENOENT`；如无对应文件可省略相应的 `cp` 行）；排除 `cli-token`（服务启动后会重新写入）；保留各数据库文件（含 `*.db-wal`）、`settings.json`、`prompts/`、`plugins/`、`files/` 与 `worker-files/`。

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

3. **解包与校验**（确认属主为 `luoli`，且组与其他用户 `go` 均无任何权限）：

   ```sh
   sudo tar -C /srv/luoli/data -xzf ~/luoli-data.tar.gz
   sudo chown -R luoli:luoli /srv/luoli/data
   sudo chmod -R go-rwx /srv/luoli/data
   sudo install -m 600 -o luoli -g luoli ~/luoli.env /srv/luoli/.env
   rm ~/luoli-data.tar.gz ~/luoli.env
   sudo ls -la /srv/luoli/data /srv/luoli/.env
   ```

4. **编辑 `.env`**：执行 `sudoedit /srv/luoli/.env`，将 `LUOLI_PROMPT` 改为 `data/persona.md`；将所有 `*_FILE` 变量指向 `data/` 目录下（这些文件**不会纳入每日备份**，须另行妥善保存）；设置 `LUOLI_PUBLIC_URL=https://luoli.example.com`；移除开发机使用的 `LUOLI_DB` 与 `LUOLI_FILES_DIR`；`LUOLI_WEB_PORT` 留空（默认使用 7310），且禁止将 `LUOLI_WEB` 设为 `off`。
5. **核对时区**：执行 `sudo grep TIMEZONE /srv/luoli/data/settings.json`；若未配置时区，则在 `.env` 中补充 `LUOLI_TIMEZONE`（例如 `Asia/Singapore`），避免默认使用 UTC 时区。
6. 删除开发机 `.env` 中的 `LUOLI_TELEGRAM_TOKEN`（原因见第 6 步）。

## 5. 配置域名、HTTPS 与首次启动

1. **配置 DNS**：添加 `A`（以及 `AAAA`）记录，**务必禁用 Cloudflare 代理**（详见第 8 步）。
2. **配置 Caddy**：执行 `sudoedit /etc/caddy/Caddyfile`，参照 `deploy/Caddyfile` 填入实际域名，重载配置并确认日志中出现 `certificate obtained successfully`：

   ```sh
   sudo systemctl reload caddy
   sudo journalctl -u caddy -n 30
   ```

3. **首次部署**（在开发机执行；输出末尾应显示「洛璃：更新完成，核心服务运行中」）：

   ```sh
   git remote add luoli deploy@luoli.example.com:/srv/luoli/repo.git
   git push luoli refactor
   ```

4. 在服务器上执行 `luoli passwd` 设置登录密码（长度不少于 12 位）；登录后建议绑定通行密钥并开启「登录通知」。
5. 查看服务日志：

   ```sh
   sudo journalctl -u luoli -f
   sudo tail -f /srv/luoli/logs/luoli.log
   ```

## 6. Bot Token 单点消费约束

Telegram 禁止同一 Bot Token 并发拉取消息。服务上线后，须删除开发机 `.env` 中的 `LUOLI_TELEGRAM_TOKEN`，本地开发调试仅使用网页面板与 CLI。

## 7. 日常运维

### 版本更新

```sh
git push luoli refactor
```

- **失败不切换**：安装依赖、构建或更新前备份任一环节失败时，部署立即中止，线上版本不受影响；切换符号链接并重启后有 15 秒探活窗口，若探活失败请参照「版本回滚」处理。
- **数据库升级不可逆**：新版本首次启动时自动升级数据库，此后旧版本无法打开。更新脚本会先行备份；不经该脚本更新的（如开发机上直接执行 `pnpm start`），须先停止服务并完成备份。
- **串行执行与重跑**：连续推送会自动排队串行处理（最长等待 10 分钟），最终仅部署最新提交。如需在服务器上重新部署当前提交：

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

若数据库已发生迁移，导致旧版本因数据库版本过高而退出，则须从 `backups/` 下的最新目录恢复数据。`requests.db` 与 `telegram.db` 未纳入备份；如回滚后报数据库版本过新，请先停止服务，移走原数据库文件及其 `-wal`、`-shm` 文件，再重启服务使其自动重建。

### 定期备份

- **备份周期**：每日 04:30–05:00（时区配置见第 3 步）以及每次版本更新前自动执行，备份文件存放在 `/srv/luoli/backups/<UTC>/` 下，保留 7 天；目前**不包含异地容灾**。
- **纳入范围**：`luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`settings.json`、`prompts/`、`plugins/` 以及 `LUOLI_PROMPT` 指定的人设文件（若不存在则跳过）。
- **排除范围**：`requests.db`、`search.db`（可自动重建）、`telegram.db`、`files/`、`worker-files/`、`.env` 以及 `*_FILE` 私钥文件。
- **体量与隐私**：`workers.db` 保存最近 30 天的执行过程（单个约 100 KB，按每日 10 个估算，每份备份约增加 30 MB，隐私级别等同于 `luoli.db`）；`location.db` 保存最近 30 天的上报点位以及长期停留记录与标记地点，即使清空数据，既有备份仍会保留至满 7 天后清理。
- **手动触发与检查**：执行 `sudo systemctl start luoli-backup.service`（**禁止以 root 身份直接运行备份脚本**，以免产生属主为 root 的文件，导致核心服务无法打开数据库）。查看备份计划与执行结果：`systemctl list-timers luoli-backup.timer`、`sudo journalctl -u luoli-backup -n 20`。

### 备份恢复

请先停止服务，**务必删除 `-wal` 与 `-shm` 文件，防止残留的 WAL 内容损坏新恢复的数据库**，然后再覆盖文件（若使用的是不包含 `workers.db`、`location.db` 的旧备份，须另行删除 `data` 目录下对应的旧库以触发重建；并按需恢复 `prompts/`、`plugins/` 与人设文件）：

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

服务启动后会自动完成以下处理：`search.db` 与 `luoli.db` 对账并重建索引；`telegram.db` 清理孤立引用；`worker-files/` 中缺失的文件标记为已过期，孤立文件自动清理。

### 语义检索（可选）

部署 OpenAI 兼容的向量服务（Ollama 纯 CPU 运行即可满足需求；Arch Linux 可执行 `pacman -S ollama` 安装，其他发行版见 https://ollama.com/download/linux）：

```sh
sudo systemctl enable --now ollama
ollama pull embeddinggemma-2:270m
curl -s http://127.0.0.1:11434/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2:270m","input":"你好"}' | head -c 200
```

在面板的「设置 → 工具与服务 → 历史消息」中填写 `http://127.0.0.1:11434/v1` 与 `embeddinggemma-2:270m`，测试通过后应用（若更换模型，请按模型卡说明调整前缀）。索引会在后台建立（1 万条消息在 CPU 上约需 1–2 分钟）；冷启动时会慢 1–2 秒，超过 5 秒将自动降级为字面检索；修改接口地址、模型或文档前缀会触发全量重算；向量服务停机期间降级为字面检索，恢复后自动补算索引。

### 常用命令

执行 `luoli passwd` 可重置登录密码（会强制全端登出，且不发送登录通知）；`luoli cli` 与 `luoli requests` 仅限在服务器本地使用。查看服务运行状态与日志：

```sh
systemctl status luoli
sudo journalctl -u luoli -n 50
```

## 8. 禁用 Cloudflare 代理

域名 DNS 必须设置为**仅解析（灰云）**，禁用代理（橙云），原因如下：

1. **100 秒超时限制**：长耗时请求会被代理层提前中断。
2. **流式响应缓冲**：导致网页面板无法逐字流式输出。
3. **真实客户端 IP 丢失**：影响限速策略与登录通知中的来源 IP 记录。

Caddy 已内置 HTTPS 支持，无需叠加 Cloudflare 代理。
