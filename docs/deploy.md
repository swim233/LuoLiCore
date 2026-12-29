# 云服务器部署指南

本指南说明如何将洛璃完整部署至单台云服务器（ADR-0034）：核心服务仅监听本机回环地址，通过 Caddy 对外提供 HTTPS（自动申请与续期证书），由 systemd 托管运行。部署完成后，本地开发机仅用于开发与测试。样例配置文件均位于 `deploy/` 目录，各文件头部已注明安装路径与配置依据。

以下命令均以 Debian 13 为基准，操作时需将 `luoli.example.com` 替换为实际子域名。以 `sudo` 开头的命令在服务器上使用管理账号执行；标注「开发机」的命令在本地开发机执行。

## 部署架构与目录结构

| 路径                          | 属主与权限 | 用途                                                                                                                                                                                |
| ----------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/srv/luoli/repo.git`         | deploy     | Git 裸仓库；开发机执行 `git push` 后由钩子触发部署                                                                                                                                  |
| `/srv/luoli/releases/`        | deploy     | 每次部署导出的版本目录（包含代码、依赖及网页构建产物），保留最近 3 个正常运行的版本                                                                                                 |
| `/srv/luoli/releases/current` | deploy     | 符号链接，指向当前生效的版本目录（由部署钩子切换）                                                                                                                                  |
| `/srv/luoli/app`              | root       | 符号链接，指向 `releases/current`；服务与命令行工具均在此目录下运行                                                                                                                 |
| `/srv/luoli/data/`            | luoli，700 | 数据目录，含 `luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`telegram.db`、`settings.json`、`prompts/`、`plugins/`、`files/`、`worker-files/`、人设及插件凭据文件等 |
| `/srv/luoli/logs/`            | luoli，700 | 日志目录，存放 `luoli.log`                                                                                                                                                          |
| `/srv/luoli/backups/`         | luoli，700 | 每日备份目录，保留 7 天                                                                                                                                                             |
| `/srv/luoli/.env`             | luoli，600 | 环境变量文件（API key、Bot token 等）                                                                                                                                               |

系统创建两个专用用户：

- **`luoli`**：运行核心服务与备份任务，禁止交互登录。数据目录、日志与 `.env` 仅对该用户可读。
- **`deploy`**：仅用于推送更新，登录 shell 设为 `git-shell`（仅允许 `git push`），在文件系统权限上无法读取数据目录。涉及 root 权限的两项操作（更新前备份、重启核心服务）通过 sudoers 精确放行对应命令。
  - _安全边界_：推送的代码最终由 `luoli` 用户执行，具备推送权限即可访问全部数据与 `.env`，因此 `deploy` 等同于服务本身，其 SSH 密钥（即开发机推送所用密钥）须按管理账号同等标准保管。

各版本目录中的 `data`、`logs`、`.env` 均为指向上表对应位置的符号链接，因此核心服务沿用开发环境的默认相对路径，无需额外指定。部署时先在新版本目录中完成依赖安装与网页构建，确认成功后再切换符号链接并重启服务；若中途失败，线上正在运行的版本不受影响。

## 1. 服务器选型与初始化

推荐规格：**非中国大陆地区**、**Debian 13**、**2 核 4 GB 内存、40 GB 磁盘**。

- **非中国大陆地区**：Telegram、模型服务、r.jina.ai 与 GitHub 均需直连；中国大陆服务器无法访问 Telegram，且域名需备案。
- **4 GB 内存**：核心服务常驻内存约数百 MB，浏览器渲染每打开一页需额外占用数百 MB，部署时构建网页亦有较高内存开销。
- **Debian 13**：默认允许普通用户创建用户命名空间（浏览器渲染沙箱 `bwrap` 依赖此特性），无需额外配置。
- **Ubuntu 24.04 及更高版本**：默认通过 AppArmor 限制普通用户创建用户命名空间，会导致 `bwrap` 无法启动、浏览器渲染不可用（网页抓取仍正常，仅跳过渲染）。若必须使用 Ubuntu，可单独为 `bwrap` 放行（未在 Ubuntu 上实测）：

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

  部署完成后，在面板「工具与服务」→「浏览器渲染」下方确认状态显示为 obscura 版本号即可。也可全局关闭限制（`sysctl kernel.apparmor_restrict_unprivileged_userns=0`），但不推荐。

- **基础安全加固**：服务器就绪后，应立即禁用 SSH 密码登录（仅允许密钥登录），安装 `unattended-upgrades` 自动应用安全补丁，并在云服务商防火墙（安全组）中仅放行 22、80、443 端口。

## 2. 安装运行环境与依赖

### 系统依赖包

```sh
sudo apt update
sudo apt install -y git curl xz-utils gnupg ca-certificates bubblewrap slirp4netns
sysctl kernel.unprivileged_userns_clone   # 预期输出为 1（Debian 默认开启）
```

无需安装 `sqlite3`：备份脚本直接使用 Node 内置的 SQLite 模块。

### Node

使用官方预编译二进制包（apt 源版本过旧）。最低版本要求为 22.19（见 `package.json` 的 `engines` 字段），建议与开发机保持同一主版本（当前为 26）。从 <https://nodejs.org/dist/> 确认该主版本的最新小版本后执行安装：

```sh
NODE=v26.15.0   # 替换为目标最新版本
cd /tmp
curl -fsSLO https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz
curl -fsSLO https://nodejs.org/dist/$NODE/SHASUMS256.txt
sha256sum -c --ignore-missing SHASUMS256.txt     # 预期输出：node-…-linux-x64.tar.xz: OK
sudo tar -xJf node-$NODE-linux-x64.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
  --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md
node --version
```

- **权限说明**：`--no-same-owner` 不可省略。root 解包时默认保留归档记录的属主（uid 1000），会导致 `/usr/local/bin` 等目录及 Node 可执行文件归属该用户，存在向 root 命令目录写入的风险。解包后应通过 `ls -ld /usr/local/bin` 确认属主为 `root`。
- **路径与升级**：systemd 服务单元中硬编码了 `/usr/local/bin/node`，若安装至其他路径需同步修改。后续升级 Node 时重复上述安装步骤，并执行 `sudo systemctl restart luoli`。

### pnpm

版本号需与 `package.json` 的 `packageManager` 字段一致（当前为 12.15.0）：

```sh
sudo npm install -g pnpm@12.15.0
pnpm --version
```

### obscura（浏览器渲染）

从 GitHub Releases 下载，版本与开发机保持一致（在开发机执行 `obscura --version` 查看）：

```sh
V=v0.2.9   # 替换为目标版本
cd /tmp
curl -fsSLO https://github.com/h4ckf0r0day/obscura/releases/download/$V/obscura-x86_64-linux.tar.gz
curl -fsSLO https://github.com/h4ckf0r0day/obscura/releases/download/$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS         # 预期输出：obscura-x86_64-linux.tar.gz: OK
tar -xzf obscura-x86_64-linux.tar.gz             # 解压出 obscura 与 obscura-worker 两个可执行文件
sudo install -m 755 obscura obscura-worker /usr/local/bin/
obscura --version
```

- **安装路径**：须置于 `/usr` 目录下（如 `/usr/local/bin`）。沙箱仅以只读方式挂载整个 `/usr`；若置于其他位置，沙箱只会挂载 `obscura` 单个文件，导致无法找到 `obscura-worker`。
- **架构适配**：ARM 架构服务器需改用 `obscura-aarch64-linux.tar.gz`。

### Caddy

使用 Caddy 官方 apt 源（Debian 自带版本较旧）：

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

安装完成后，Caddy 自动作为系统服务运行（属主 `caddy`），配置文件位于 `/etc/caddy/Caddyfile`，于第 5 步修改。

## 3. 创建用户、目录与部署配置

### 创建用户与目录

```sh
sudo useradd --system --home-dir /srv/luoli --no-create-home --shell /usr/sbin/nologin luoli
sudo useradd --create-home --shell /usr/bin/git-shell deploy

sudo mkdir -p /srv/luoli/data /srv/luoli/logs /srv/luoli/backups /srv/luoli/releases /srv/luoli/repo.git
sudo chown luoli:luoli /srv/luoli/data /srv/luoli/logs /srv/luoli/backups
sudo chmod 700 /srv/luoli/data /srv/luoli/logs /srv/luoli/backups
sudo chown deploy:deploy /srv/luoli/releases /srv/luoli/repo.git
sudo ln -s releases/current /srv/luoli/app
```

`/srv/luoli` 本身归 `root` 所有，`deploy` 仅对 `repo.git` 与 `releases/` 具备写权限。

### 配置部署 SSH 密钥

开发机执行，将公钥上传至服务器（若无密钥对，先运行 `ssh-keygen -t ed25519`）：

```sh
scp ~/.ssh/id_ed25519.pub 管理账号@luoli.example.com:/tmp/deploy.pub
```

服务器执行：

```sh
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
sudo install -m 600 -o deploy -g deploy /tmp/deploy.pub /home/deploy/.ssh/authorized_keys
```

### 安装部署配置文件

开发机执行，将 `deploy/` 目录上传至服务器：

```sh
scp -r deploy 管理账号@luoli.example.com:/tmp/luoli-deploy
```

服务器执行：

```sh
cd /tmp/luoli-deploy
sudo -u deploy git init --bare /srv/luoli/repo.git
sudo install -m 755 -o deploy -g deploy post-receive /srv/luoli/repo.git/hooks/post-receive
sudo install -m 644 luoli.service luoli-backup.service luoli-backup.timer /etc/systemd/system/
sudo install -m 755 luoli /usr/local/bin/luoli
sudo visudo -f /etc/sudoers.d/luoli-deploy      # 内容参考 deploy/sudoers 末尾一行
sudo systemctl daemon-reload
sudo systemctl enable luoli.service
sudo systemctl enable --now luoli-backup.timer
```

- **部署分支**：钩子默认仅部署 `refactor` 分支；如需更改，修改 `post-receive` 顶部的 `branch=` 变量。
- **链路本地地址访问限制**：`luoli.service` 通过 `IPAddressDeny=169.254.0.0/16 fe80::/10` 禁止核心服务访问链路本地地址，防止浏览器渲染沙箱被攻破后读取云元数据服务（`169.254.169.254`）中的实例凭据。
  - _DNS 检查_：启用前检查 `/etc/resolv.conf`；若 `nameserver` 以 `169.254.` 开头，该规则会一并拦截 DNS 请求，需先切换为 `systemd-resolved`（使 `resolv.conf` 指向 `127.0.0.53`）。
  - _其他云元数据地址_：若云服务商使用非链路本地地址，需额外追加至该行，例如阿里云 `100.100.100.200/32`、AWS IPv6 元数据 `fd00:ec2::254/128`。
  - _内网网段_：其他内网网段默认不拦截。如需封禁，可追加 `10.0.0.0/8 172.16.0.0/12 192.168.0.0/16`，但须确保不拦截位于内网的模型接口或代理；`127.0.0.0/8` 禁止拦截（Caddy 经本机转发请求）。
- **备份时区**：`luoli-backup.timer` 显式指定了 `OnCalendar=*-*-* 04:30 Asia/Singapore`，不随系统时区（通常为 UTC）变化。按实际时区修改后，执行 `sudo systemctl daemon-reload` 生效。
- **运维命令入口**：`/usr/local/bin/luoli` 用于在服务器上以 `luoli` 身份执行 `passwd`、`cli`、`requests` 子命令（详见第 7 步）。

> 请勿在此时推送代码。需先完成第 4、5 步的数据与 `.env` 迁移，否则推送钩子会直接启动核心服务。

## 4. 迁移本地数据

1. **停止开发机服务**：在开发机运行核心服务的终端按 `Ctrl+C`，等待输出「正在退出……」后进程自行结束，确保各 SQLite 数据库的 `-wal` 文件均已合并回主文件。
2. **打包数据与外部凭据**：打包数据目录（默认为仓库下的 `data/`；若设置了 `LUOLI_DB`，则为其所在目录），并一并纳入两类位于数据目录之外的文件：
   - **人设文件**：`.env` 中 `LUOLI_PROMPT` 指向的文件。
   - **插件凭据文件**：`.env` 中以 `_FILE` 结尾的各项所指向的文件（例如和风天气私钥 `QWEATHER_PRIVATE_KEY_FILE`）。若遗漏，服务启动时对应插件将无法安装，且仅报文件不可读（`ENOENT`），不易定位为迁移缺失。

   数据目录应包含：`luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`telegram.db`、`requests.db`、`search.db`、`settings.json`、`prompts/`、`plugins/`、`files/`、`worker-files/`，以及尚存在的 `*.db-wal` 文件。无需包含 `cli-token`（核心服务每次启动都会重写该文件）。

   归档文件含全部历史对话，`.env` 含 API key 与 Bot token：须在 `umask 077` 下打包并传输至双方用户家目录（避免放入全局可读的 `/tmp`），操作完毕后立即删除临时文件。

   ```sh
   # 在开发机的仓库根目录执行
   (
     umask 077
     cp 人设文件的路径 data/persona.md
     cp 私钥文件的路径 data/qweather-key.pem   # 将各 *_FILE 环境变量指向的文件一并复制至 data/；无此类文件时可省略此行
     tar -C data -czf ~/luoli-data.tar.gz --exclude=cli-token .
     cp .env ~/luoli.env
   )
   scp ~/luoli-data.tar.gz ~/luoli.env 管理账号@luoli.example.com:
   rm ~/luoli-data.tar.gz ~/luoli.env
   ```

3. **服务器解包与权限校验**：导入数据，清理临时包并核对属主与权限：

   ```sh
   sudo tar -C /srv/luoli/data -xzf ~/luoli-data.tar.gz
   sudo chown -R luoli:luoli /srv/luoli/data
   sudo chmod -R go-rwx /srv/luoli/data
   sudo install -m 600 -o luoli -g luoli ~/luoli.env /srv/luoli/.env
   rm ~/luoli-data.tar.gz ~/luoli.env
   sudo ls -la /srv/luoli/data /srv/luoli/.env   # 预期属主均为 luoli，其余用户无任何权限
   ```

4. **调整服务器环境变量**：执行 `sudoedit /srv/luoli/.env`（保存时保留原有属主与权限），逐项核对以下启动项：
   - `LUOLI_PROMPT=data/persona.md`（相对工作目录路径）。
   - 所有 `_FILE` 结尾的启动项改为数据目录内路径，例如 `QWEATHER_PRIVATE_KEY_FILE=data/qweather-key.pem`（相对工作目录；绝对路径为 `/srv/luoli/data/qweather-key.pem`）。此类文件与 `.env` 同属密钥，不纳入每日备份，需自行另存副本。
   - `LUOLI_PUBLIC_URL=https://luoli.example.com`（与第 5 步域名一致）。
   - 移除指向开发机路径的 `LUOLI_DB`、`LUOLI_FILES_DIR` 等启动项（未设置时默认使用 `data/` 下路径）。
   - 保持 `LUOLI_WEB_PORT` 未设置（Caddy 默认反向代理至 7310），且 `LUOLI_WEB` 不得设为 `off`。
5. **设置时区**：云服务器系统时区通常为 UTC，核心服务依据设置中的时区计算任务触发、数据统计与发给助手的时间。首次启动前先确认 `settings.json` 中是否已含 `LUOLI_TIMEZONE`（`sudo grep TIMEZONE /srv/luoli/data/settings.json`）；若无，在 `.env` 中补充实际时区，例如 `LUOLI_TIMEZONE=Asia/Singapore`（启动后亦可在面板「通用」→「时区」中修改）。
6. **移除开发机 Bot token**：删除开发机 `.env` 中的 `LUOLI_TELEGRAM_TOKEN`（原因见第 6 步）。

## 5. 配置域名、HTTPS 与首次启动

1. **配置 DNS**：在域名解析中添加指向服务器 IP 的 `A` 记录（如有 IPv6 补充 `AAAA` 记录）。**仅启用 DNS 解析，切勿开启 Cloudflare 代理**（原因见第 8 步）。
2. **配置 Caddy**：执行 `sudoedit /etc/caddy/Caddyfile`，参照 `deploy/Caddyfile` 填入内容，将域名替换为实际值（与 `LUOLI_PUBLIC_URL` 保持一致），然后重载配置：

   ```sh
   sudo systemctl reload caddy
   sudo journalctl -u caddy -n 30     # reload 时触发证书申请（须 DNS 先生效），日志出现 certificate obtained successfully 即表示成功
   ```

3. **首次部署**：在开发机执行：

   ```sh
   git remote add luoli deploy@luoli.example.com:/srv/luoli/repo.git
   git push luoli refactor
   ```

   终端将依次输出钩子的各阶段进度（导出代码、安装依赖、构建网页、切换版本、重启核心服务），末尾显示「洛璃：更新完成，核心服务运行中」即表示成功。

4. **设置面板密码**：在服务器执行 `luoli passwd`，连续输入两次密码（至少 12 个字符）。
5. **登录与初始化**：访问 `https://luoli.example.com`，使用密码登录后，在「账号」中绑定通行密钥并填写「登录通知」。
6. **查看日志**：

   ```sh
   sudo journalctl -u luoli -f                 # 查看启动日志与错误信息
   sudo tail -f /srv/luoli/logs/luoli.log      # 实时查看结构化日志（JSON Lines）
   ```

## 6. Bot Token 单点消费约束

Telegram 不允许同一 Bot token 在多处同时拉取消息，并发连接会相互挤占。服务器上线后，本地开发时须禁用 bot 连接：移除开发机 `.env` 中的 `LUOLI_TELEGRAM_TOKEN`（启动时会提示「没有设置 LUOLI_TELEGRAM_TOKEN，不启动 Telegram」），仅通过网页面板与 CLI 进行调试。

## 7. 日常运维

### 版本更新

在开发机执行：

```sh
git push luoli refactor
```

- **失败回护**：安装依赖、构建网页或更新前备份任意一步失败时，钩子不会切换版本或重启服务，线上实例保持原状；根据终端报错修复后重新推送即可。
- **启动探活**：切换版本并重启后，钩子等待 15 秒检查核心服务状态。若未正常运行，将输出「新版本未正常运行（…）」，可按下方「退回旧版本」回滚。
- **并发推送串行化**：短时间内连续推送时，后一次部署会等待前一次完成（最长等待 10 分钟，超时输出「另一次更新正在进行，本次未更新」）；等待期间若分支又有新提交，最终仅部署最新提交。
- **重跑同一提交**：若需重新部署同一提交（如修复服务器网络后重试依赖安装），直接推送不会触发钩子，可在服务器手动执行：

  ```sh
  cd /srv/luoli/repo.git
  sudo -u deploy -H sh -c 'git rev-parse refactor | sed "s|.*|0 & refs/heads/refactor|" | hooks/post-receive'
  ```

### 版本回滚

```sh
ls /srv/luoli/releases/*/.luoli-deployed            # 列出已验证运行成功的版本（按时间排序）
readlink /srv/luoli/releases/current                # 查看当前生效的版本
sudo -u deploy ln -sfn /srv/luoli/releases/旧的目录 /srv/luoli/releases/current.new
sudo -u deploy mv -T /srv/luoli/releases/current.new /srv/luoli/releases/current
sudo systemctl restart luoli
```

若新版本已执行数据库结构迁移，旧版本启动时会因版本不兼容而退出（日志提示库版本高于程序版本）。此时需按下方「从备份恢复」将数据库回退至更新前自动生成的那份备份（即 `backups/` 下最新目录）。

- **未纳入备份的数据库**：`requests.db` 与 `telegram.db` 不在备份范围内。若日志提示「请求记录的数据库版本比程序新」或「telegram.db 的版本比程序新」，停止核心服务后将该文件及其同名的 `-wal`、`-shm` 文件移走再重新启动；核心服务会自动新建空库，原有请求记录保留在移走的文件中。

### 定期备份

- **备份周期与保留**：每日 4:30 至 5:00 之间执行一次（以 `luoli-backup.timer` 指定的时区为准，见第 3 步「装上样例文件」），且每次更新前自动执行一次。备份输出至 `/srv/luoli/backups/<UTC 时间>/`，保留 7 天。
- **纳入范围**：`luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`settings.json`、`prompts/`（面板修改过的提示词）、`plugins/`（数据目录的插件）以及人设文件（`LUOLI_PROMPT` 所指文件，以原文件名保存）。尚未生成的文件或目录（如未修改提示词时的 `prompts/`）自动跳过。
- **排除范围**：`requests.db`（体积最大，仅为请求记录）、`search.db`（可由 `luoli.db` 重建）、`telegram.db`（丢失仅影响未下载图片的补全及贴纸重下）、`files/`（图片与文件）、`worker-files/`（worker 存放的文件，最多保留 30 天）、`.env`。
- **体量与隐私说明**：
  - `workers.db` 保存 worker 每一步的过程（保留 30 天），随备份一并导出。单个约十余步、每步读取两个网页的 worker 约占 100 KB；若每日分派 10 个，每份备份增量约 30 MB。其中包含群聊发言与网页正文，隐私级别与 `luoli.db` 相同。
  - `location.db` 保存手机上报的位置（保留 30 天）、由此计算的历史停留记录（长期保留）与标记的地点，随备份一并导出。清空位置虽会同时清除上报点与历史停留，但历史备份中仍保留副本，需待满 7 天自动清理。
- **手动触发与检查**：执行 `sudo systemctl start luoli-backup.service` 可手动备份（禁止以 root 直接执行备份脚本，以免在数据目录残留 root 属主文件导致核心服务无法打开数据库）。查看计划时间：`systemctl list-timers luoli-backup.timer`；查看执行结果：`sudo journalctl -u luoli-backup -n 20`。
- **异地容灾**：备份与服务位于同一台服务器，不提供异地复制；整机故障时备份将一并丢失。

### 备份恢复

```sh
sudo systemctl stop luoli
B=/srv/luoli/backups/20261218-043000    # 指定待恢复的备份目录
D=/srv/luoli/data
# 先删除待替换库对应的 -wal、-shm 文件，避免残留 WAL 并入新库导致损坏
sudo -u luoli rm -f $D/luoli.db-wal $D/luoli.db-shm $D/web.db-wal $D/web.db-shm $D/feeds.db-wal $D/feeds.db-shm $D/workers.db-wal $D/workers.db-shm $D/location.db-wal $D/location.db-shm
sudo -u luoli cp $B/luoli.db $B/web.db $B/feeds.db $B/workers.db $B/location.db $B/settings.json $D/
# 若旧备份不含 workers.db 或 location.db，cp 会提示缺失但其余文件照常复制；请另行删除数据目录中的对应旧库，重启时将自动重建
# 如需一并回退提示词、插件与人设（仅当备份中包含时）：整目录替换，人设按 LUOLI_PROMPT 路径放回
sudo -u luoli sh -c "rm -rf $D/prompts && cp -a $B/prompts $D/"
sudo -u luoli sh -c "rm -rf $D/plugins && cp -a $B/plugins $D/"
sudo -u luoli cp $B/persona.md $D/persona.md
sudo systemctl start luoli
```

恢复后无需手动处理以下三项：

- **`search.db`**：核心服务启动时自动与 `luoli.db` 对账重建历史消息索引。
- **`telegram.db`**：若待补全图片关联的消息在恢复后的数据库中已不存在，对应记录自动清除。
- **`worker-files/`**：缺失文件的编号在助手再次发送时将提示不存在或已过期；无记录的残留文件在启动时自动清理。

### 语义检索（可选）

字面检索开箱即用，无需额外依赖。如需支持语义检索（如按意图查询「谁推荐过吃辣的馆子」），可另行部署 OpenAI 兼容的向量服务。以下以 Ollama 为例，仅需 CPU 即可运行：

```sh
# 安装：Arch Linux 可执行 pacman -S ollama，其他发行版见 https://ollama.com/download/linux；安装后设为开机自启
sudo systemctl enable --now ollama
ollama pull embeddinggemma-2:270m
# 验证连通性：返回向量数组即表示正常
curl -s http://127.0.0.1:11434/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2:270m","input":"你好"}' | head -c 200
```

在面板「设置 → 工具与服务 → 历史消息」中填写接口地址 `http://127.0.0.1:11434/v1`、模型 `embeddinggemma-2:270m`，点击「测试连接」，通过后点击「应用」。两个前缀默认适配该模型，无需改动；更换其他模型时按对应模型卡修改（无前缀则清空）。

- **后台建索引**：应用后后台自动为历史消息计算向量，状态行显示实时进度；1 万条消息在 CPU 上约需 1～2 分钟。
- **冷启动与超时**：Ollama 空闲数分钟会自动卸载模型，此后首次检索将多耗时 1～2 秒；超过 5 秒时本次检索仅返回字面结果。
- **变更与降级**：更换接口地址、模型或文档前缀会触发全量重算。Ollama 停止期间不影响正常使用（仅缺失语义检索一路），服务恢复后自动补算。

### 重置登录密码

在服务器执行 `luoli passwd` 设置新密码；操作会强制所有已登录设备退出，且不发送登录通知。

### CLI

仅限在服务器上使用：运行 `luoli cli`（自动以 `luoli` 身份执行并读取令牌文件）。导出请求记录使用 `luoli requests`。

### 查看运行状态

```sh
systemctl status luoli
sudo journalctl -u luoli -n 50
```

## 8. 禁用 Cloudflare 代理

若域名托管于 Cloudflare，DNS 记录应仅开启解析（灰色云图标），切勿开启代理（橙色云图标）：

- **超时限制**：Cloudflare 代理等待源站响应最长 100 秒，耗时较长的请求会被中断。
- **流式缓冲**：代理会缓冲实时事件，导致面板无法逐字展示输出。
- **真实 IP 丢失**：来源 IP 会被替换为 Cloudflare 节点地址，影响限速判定及登录通知中的 IP 记录。

Caddy 已内置 HTTPS 与证书自动管理，无需额外叠加代理层。
