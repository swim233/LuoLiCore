# 部署到云服务器

把洛璃整套搬到一台云服务器上（ADR-0034）：核心服务只监听本机，经 Caddy 对外（https、自动证书），用 systemd 跑。这台电脑以后只做开发、测试。样例文件都在 `deploy/`，每个文件开头写了装在哪、为什么这样配。

下面的命令都按 Debian 13 写，`luoli.example.com` 换成自己的子域名。以 `sudo` 开头的在服务器上用自己的管理账号执行；写着「这台电脑上」的在开发机上执行。

## 装好以后的样子

| 路径                          | 谁的       | 是什么                                                                                                                                                                             |
| ----------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/srv/luoli/repo.git`         | deploy     | 裸仓库，这台电脑 `git push` 到这里，钩子负责更新                                                                                                                                   |
| `/srv/luoli/releases/`        | deploy     | 每次更新导出的版本目录（代码、依赖、构建好的网页），留最近 3 个正常跑过的                                                                                                          |
| `/srv/luoli/releases/current` | deploy     | 指向正在用的版本目录（钩子换它）                                                                                                                                                   |
| `/srv/luoli/app`              | root       | 指向 `releases/current`，服务、命令都在这里运行                                                                                                                                    |
| `/srv/luoli/data/`            | luoli，700 | 数据目录：`luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`telegram.db`、`settings.json`、`prompts/`、`plugins/`、`files/`、`worker-files/`、人设、插件凭据的文件…… |
| `/srv/luoli/logs/`            | luoli，700 | `luoli.log`                                                                                                                                                                        |
| `/srv/luoli/backups/`         | luoli，700 | 每天的备份，留 7 天                                                                                                                                                                |
| `/srv/luoli/.env`             | luoli，600 | 环境变量（API key、Bot token……）                                                                                                                                                   |

两个用户：

- `luoli`：跑核心服务和备份，不能登录。数据、日志、`.env` 只有它读得到。
- `deploy`：只用来推送更新，登录 shell 是 `git-shell`（只能 git push），文件权限上读不了数据。要 root 的两件事（更新前备份、重启核心服务）由 sudo 只放开这两条命令。但推上去的代码由 `luoli` 运行，能推送就能让它做任何事（读数据和 `.env`），所以 deploy 等同于服务本身：它的 SSH 密钥（就是这台电脑上推送用的那把）要和管理账号的一样保管。

版本目录里的 `data`、`logs`、`.env` 是指向上面那几个的链接，所以核心服务照开发时的写法找文件，不用另配路径。更新时先在新的版本目录里装好、构建好，成了才换链接、重启；失败时正在跑的那个版本一点没动。

## 1. 选服务器

推荐：**不在中国大陆**，**Debian 13**，**2 核 4 GB 内存，40 GB 盘**。

- 不在大陆：Telegram、模型服务、r.jina.ai、GitHub 都要直连；大陆的机器连不上 Telegram，网站还要备案。
- 4 GB：核心服务本身几百 MB，浏览器渲染每开一页再要几百 MB，更新时构建网页也吃内存。
- Debian 13：普通用户能建用户命名空间（浏览器渲染的沙箱 bwrap 要这个），默认就开着，不用配。
- **Ubuntu 24.04 起**默认限制普通用户建用户命名空间（AppArmor），bwrap 起不来，浏览器渲染不可用（抓取网页照旧，只是不渲染）。非用 Ubuntu 不可的话，给 bwrap 单独放开（没在 Ubuntu 上试过）：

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

  装好以后看面板「工具与服务」里「浏览器渲染」下面的状态：是 obscura 的版本号就行了。整台机器关掉这个限制（`sysctl kernel.apparmor_restrict_unprivileged_userns=0`）也行，但不推荐。

服务器到手以后先做的：只许用密钥登录 SSH（关掉密码登录），装上 `unattended-upgrades` 自动打安全补丁。云服务商的防火墙（安全组）只开 22、80、443。

## 2. 装东西

### 系统里的包

```sh
sudo apt update
sudo apt install -y git curl xz-utils gnupg ca-certificates bubblewrap slirp4netns
sysctl kernel.unprivileged_userns_clone   # 应当是 1（Debian 默认）
```

`sqlite3` 不用装：备份用 Node 自带的 SQLite。

### Node

用官方的二进制，不用 apt 里的（版本太旧）。最低 22.19（`package.json` 的 `engines`），推荐和开发机用同一个大版本（现在是 26）。在 <https://nodejs.org/dist/> 里找这个大版本最新的一版：

```sh
NODE=v26.15.0   # 换成最新的
cd /tmp
curl -fsSLO https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz
curl -fsSLO https://nodejs.org/dist/$NODE/SHASUMS256.txt
sha256sum -c --ignore-missing SHASUMS256.txt     # 应当输出「node-…-linux-x64.tar.xz: OK」
sudo tar -xJf node-$NODE-linux-x64.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
  --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md
node --version
```

`--no-same-owner` 不能省：root 解包时默认照包里记的属主（uid 1000）设，`/usr/local/bin` 这几个目录连同 Node 都会归到服务器上 uid 1000 的那个用户，它就能往 root 的命令目录里放东西。解完 `ls -ld /usr/local/bin` 应当是 root。服务文件里写的是 `/usr/local/bin/node`，装在别处要跟着改。以后升级 Node 同样这样装一遍，再 `sudo systemctl restart luoli`。

### pnpm

版本照 `package.json` 的 `packageManager`（现在是 12.15.0）：

```sh
sudo npm install -g pnpm@12.15.0
pnpm --version
```

### obscura（浏览器渲染）

从 GitHub 的发布页下载，版本和开发机一样（这台电脑上 `obscura --version` 看）：

```sh
V=v0.2.9   # 换成要的版本
cd /tmp
curl -fsSLO https://github.com/h4ckf0r0day/obscura/releases/download/$V/obscura-x86_64-linux.tar.gz
curl -fsSLO https://github.com/h4ckf0r0day/obscura/releases/download/$V/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS         # 应当输出「obscura-x86_64-linux.tar.gz: OK」
tar -xzf obscura-x86_64-linux.tar.gz             # 解出 obscura、obscura-worker 两个文件
sudo install -m 755 obscura obscura-worker /usr/local/bin/
obscura --version
```

要放在 `/usr` 下面（`/usr/local/bin` 就是）：沙箱把整个 `/usr` 只读地挂进去，放在别处时只挂 `obscura` 这一个文件，`obscura-worker` 就找不到了。ARM 的服务器换成 `obscura-aarch64-linux.tar.gz`。

### Caddy

用 Caddy 官方的 apt 源（Debian 自带的版本旧）：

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

装好以后 Caddy 已经作为系统服务跑着（用户 `caddy`），配置在 `/etc/caddy/Caddyfile`，第 5 步再改。

## 3. 建用户、目录，第一次部署

### 用户和目录

```sh
sudo useradd --system --home-dir /srv/luoli --no-create-home --shell /usr/sbin/nologin luoli
sudo useradd --create-home --shell /usr/bin/git-shell deploy

sudo mkdir -p /srv/luoli/data /srv/luoli/logs /srv/luoli/backups /srv/luoli/releases /srv/luoli/repo.git
sudo chown luoli:luoli /srv/luoli/data /srv/luoli/logs /srv/luoli/backups
sudo chmod 700 /srv/luoli/data /srv/luoli/logs /srv/luoli/backups
sudo chown deploy:deploy /srv/luoli/releases /srv/luoli/repo.git
sudo ln -s releases/current /srv/luoli/app
```

`/srv/luoli` 本身留给 root：deploy 只能动 `repo.git` 和 `releases/`。

### 推送用的密钥

这台电脑上，把公钥拷过去（没有就先 `ssh-keygen -t ed25519`）：

```sh
scp ~/.ssh/id_ed25519.pub 管理账号@luoli.example.com:/tmp/deploy.pub
```

服务器上：

```sh
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
sudo install -m 600 -o deploy -g deploy /tmp/deploy.pub /home/deploy/.ssh/authorized_keys
```

### 装上样例文件

这台电脑上，把 `deploy/` 拷到服务器：

```sh
scp -r deploy 管理账号@luoli.example.com:/tmp/luoli-deploy
```

服务器上：

```sh
cd /tmp/luoli-deploy
sudo -u deploy git init --bare /srv/luoli/repo.git
sudo install -m 755 -o deploy -g deploy post-receive /srv/luoli/repo.git/hooks/post-receive
sudo install -m 644 luoli.service luoli-backup.service luoli-backup.timer /etc/systemd/system/
sudo install -m 755 luoli /usr/local/bin/luoli
sudo visudo -f /etc/sudoers.d/luoli-deploy      # 内容照 deploy/sudoers 的最后一行
sudo systemctl daemon-reload
sudo systemctl enable luoli.service
sudo systemctl enable --now luoli-backup.timer
```

- 钩子只部署 `refactor` 这个分支（改别的就改 `post-receive` 开头的 `branch=`）。
- `luoli.service` 不许核心服务连链路本地地址（`IPAddressDeny=169.254.0.0/16 fe80::/10`）：云服务器的元数据服务在 `169.254.169.254`，那里有实例的凭据，浏览器渲染的沙箱被攻破时不能让它连过去。
  - 装之前看一眼 `/etc/resolv.conf`：`nameserver` 是 `169.254.` 开头的，这一行会把 DNS 也挡掉，先改用 systemd-resolved（`resolv.conf` 指向 `127.0.0.53`）。
  - 元数据在别处的云要另加：阿里云 `100.100.100.200/32`，AWS 的 IPv6 元数据 `fd00:ec2::254/128`。
  - 别的内网网段默认不挡，要挡就加在这一行后面（如 `10.0.0.0/8 172.16.0.0/12 192.168.0.0/16`）。模型的接口、代理在内网里时别挡它们；`127.0.0.0/8` 不能挡，Caddy 从本机连进来。
- 备份的时刻写明了时区：`luoli-backup.timer` 里是 `OnCalendar=*-*-* 04:30 Asia/Singapore`，不跟服务器系统的时区（多半是 UTC）。照自己所在的时区改这一行，改了以后 `sudo systemctl daemon-reload`。
- `luoli` 这个命令是在服务器上以 luoli 的身份跑 `passwd`、`cli`、`requests` 用的（见第 7 步）。

先别推送：第 4、5 步把数据和 `.env` 放好再推，推送时钩子会直接启动核心服务。

## 4. 搬数据

1. 停掉这台电脑上的核心服务（在它的终端里按 Ctrl+C，等它打出「正在退出……」后自己退出）。停干净以后库的 `-wal` 都并回主文件了。
2. 打包数据目录（默认是仓库里的 `data/`，`LUOLI_DB` 改过就是它所在的目录），连同两类数据目录外面的文件：
   - 人设文件：`.env` 里 `LUOLI_PROMPT` 指向的；
   - 插件凭据的文件：`.env` 里以 `_FILE` 结尾的那几项指向的，如和风天气的私钥（`QWEATHER_PRIVATE_KEY_FILE`）。漏了的话服务器上这个服务装不上，起来时只说那个文件读不了（`ENOENT`），看不出是搬家漏的。

   数据目录里要带上的：`luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`telegram.db`、`requests.db`、`search.db`、`settings.json`、`prompts/`、`plugins/`、`files/`、`worker-files/`；有 `*.db-wal` 的也一起带上。`cli-token` 不用（服务每次启动重写）。包里是全部对话，`.env` 里是 API key 和 Bot token：在 `umask 077` 下打包、拷贝（只有自己能读），放在两边自己的家目录里，不放谁都能读的 `/tmp`，用完删掉。

   ```sh
   # 这台电脑上，在仓库目录里
   (
     umask 077
     cp 人设文件的路径 data/persona.md
     cp 私钥文件的路径 data/qweather-key.pem   # 每个 *_FILE 指向的文件都这样拷进 data/；没有就不要这一行
     tar -C data -czf ~/luoli-data.tar.gz --exclude=cli-token .
     cp .env ~/luoli.env
   )
   scp ~/luoli-data.tar.gz ~/luoli.env 管理账号@luoli.example.com:
   rm ~/luoli-data.tar.gz ~/luoli.env
   ```

3. 服务器上放进去，删掉拷过来的，核对权限：

   ```sh
   sudo tar -C /srv/luoli/data -xzf ~/luoli-data.tar.gz
   sudo chown -R luoli:luoli /srv/luoli/data
   sudo chmod -R go-rwx /srv/luoli/data
   sudo install -m 600 -o luoli -g luoli ~/luoli.env /srv/luoli/.env
   rm ~/luoli-data.tar.gz ~/luoli.env
   sudo ls -la /srv/luoli/data /srv/luoli/.env   # 都应当是 luoli 的，别人没有任何权限
   ```

4. 改服务器上的 `.env`（`sudoedit /srv/luoli/.env`，存回去时属主、权限不变）：
   - `LUOLI_PROMPT=data/persona.md`（相对于工作目录）；
   - 以 `_FILE` 结尾的那几项改成数据目录里的路径，如 `QWEATHER_PRIVATE_KEY_FILE=data/qweather-key.pem`（相对于工作目录；写绝对路径就是 `/srv/luoli/data/qweather-key.pem`）。这些文件和 `.env` 一样是密钥，不在每天的备份里，自己另外留一份；
   - `LUOLI_PUBLIC_URL=https://luoli.example.com`（第 5 步）；
   - 删掉指向这台电脑路径的 `LUOLI_DB`、`LUOLI_FILES_DIR` 之类（不设就是 `data/` 下面）；
   - `LUOLI_WEB_PORT` 不设（Caddy 转到 7310）；`LUOLI_WEB` 不能是 `off`。
5. **时区**：服务器的系统时区多半是 UTC，核心服务按设置里的时区算任务、数据统计和发给她的时间。第一次启动前看一眼 `settings.json` 里有没有 `LUOLI_TIMEZONE`（`sudo grep TIMEZONE /srv/luoli/data/settings.json`）；没有就在 `.env` 里加一行自己所在的时区，如 `LUOLI_TIMEZONE=Asia/Singapore`（启动以后也能在面板「通用」「时区」里改）。
6. 这台电脑上的 `.env` 里删掉 `LUOLI_TELEGRAM_TOKEN`（见第 6 步）。

## 5. 域名、Caddy、启动、设密码

1. 在域名的 DNS 里加一条 A 记录（有 IPv6 再加 AAAA），子域名指向服务器的 IP。**只做 DNS 解析，不要开 Cloudflare 的代理**（见第 8 步）。
2. Caddy：`sudoedit /etc/caddy/Caddyfile`，内容照 `deploy/Caddyfile`，域名换成自己的（和 `LUOLI_PUBLIC_URL` 一致），然后：

   ```sh
   sudo systemctl reload caddy
   sudo journalctl -u caddy -n 30     # reload 时就申请证书（DNS 要先生效），看到 certificate obtained successfully 就好了
   ```

3. 第一次部署：这台电脑上

   ```sh
   git remote add luoli deploy@luoli.example.com:/srv/luoli/repo.git
   git push luoli refactor
   ```

   屏幕上能看到钩子的每一步（导出、安装依赖、构建网页、切换到新版本、重启核心服务），最后一行是「洛璃：更新完成，核心服务运行中」。

4. 设面板的密码：服务器上 `luoli passwd`（输两遍，至少 12 个字符）。
5. 打开 `https://luoli.example.com`，用密码登录；在「账号」里添加通行密钥、填「登录通知」。
6. 看日志：

   ```sh
   sudo journalctl -u luoli -f                 # 启动时的提示、出错
   sudo tail -f /srv/luoli/logs/luoli.log      # 详细的日志（JSON，一行一条）
   ```

## 6. 同一个 bot token 只能一处收消息

Telegram 同一个 bot 只许一个地方取消息，两处同时连着时会互相顶掉。服务器上跑着以后，这台电脑上开发时不连 bot：`.env` 里不设 `LUOLI_TELEGRAM_TOKEN`（启动时会打出「没有设置 LUOLI_TELEGRAM_TOKEN，不启动 Telegram」），只用面板和 CLI 测。

## 7. 日常

### 更新

这台电脑上：

```sh
git push luoli refactor
```

- 安装依赖、构建网页、备份任何一步失败，都不换版本、不重启，正在跑的照常；屏幕上有原因，改好再推。
- 切换到新版本以后等 15 秒看核心服务在不在运行。不在时屏幕上是「新版本未正常运行（…）」，按下面「退回旧版本」处理。
- 两次推送挨得很近时，后来的那次等前一次做完再做（最多等 10 分钟，过了就报「另一次更新正在进行，本次未更新」）；等的时候分支又被推过的，只部署最后推的那个提交。
- 同一个提交再部署一次（比如服务器上装依赖失败、修好了网络）：推送不会再触发钩子，在服务器上手动跑一遍：

  ```sh
  cd /srv/luoli/repo.git
  sudo -u deploy -H sh -c 'git rev-parse refactor | sed "s|.*|0 & refs/heads/refactor|" | hooks/post-receive'
  ```

### 退回旧版本

```sh
ls /srv/luoli/releases/*/.luoli-deployed            # 正常跑过的版本，按时间排
readlink /srv/luoli/releases/current                # 正在用的
sudo -u deploy ln -sfn /srv/luoli/releases/旧的目录 /srv/luoli/releases/current.new
sudo -u deploy mv -T /srv/luoli/releases/current.new /srv/luoli/releases/current
sudo systemctl restart luoli
```

新版本已经给库升了级时，旧版本起不来（日志里说库的版本比程序新），这时还要把库恢复成更新前那一份备份（`backups/` 里最新的那个，钩子在换版本之前备份的），见下面「从备份恢复」。`requests.db`、`telegram.db` 不在备份里：说版本比程序新的是它们时（「请求记录的数据库版本比程序新」「telegram.db 的版本比程序新」），停掉核心服务，把那一个连同旁边的 `-wal`、`-shm` 挪开再启动，核心服务新建一份，以前的请求记录留在挪开的文件里。

### 备份

- 每天 4:30 到 5:00 之间一次（按 `luoli-backup.timer` 里写的时区，见第 3 步「装上样例文件」），每次更新前也一次，放在 `/srv/luoli/backups/<UTC 时间>/`，留 7 天。备份 `luoli.db`、`web.db`、`feeds.db`、`workers.db`、`location.db`、`settings.json`、`prompts/`（面板里改过的提示词）、`plugins/`（数据目录的插件）和人设文件（`LUOLI_PROMPT` 指向的，备份里用它原来的文件名）；`requests.db`（最大，只是记录）、`search.db`（能从 `luoli.db` 重建）、`telegram.db`（丢了只是几张没下载到的图不补、贴纸重新下载一次）、`files/`（图片、文件）、`worker-files/`（worker 存的文件，最多留 30 天）、`.env` 不备份。还没有的（比如没改过提示词就没有 `prompts/`）跳过。
- `workers.db` 里有 worker 每一步的过程，留 30 天，也跟着备份：走十来步、每步读两个网页的一个约 100 KB，每天派十个时，每份备份大约多 30 MB。里面有群里的话和网页的内容，和 `luoli.db` 一样当隐私看。
- `location.db` 里有手机上报的位置（留 30 天）、由它们整理出的历史位置（一直留着）和标记的地点，也跟着备份。清空位置会把上报的位置和历史位置一起清掉，但以前的备份里两样都还有，要等它们满 7 天删掉。
- 手动备份一次：`sudo systemctl start luoli-backup.service`（备份脚本以 root 运行时报错退出：那样会在数据目录里留下 root 的文件，核心服务打不开库）。
- 看上次、下次什么时候：`systemctl list-timers luoli-backup.timer`；结果：`sudo journalctl -u luoli-backup -n 20`。
- 备份就在同一台服务器上：服务器整个坏了，备份也一起没了（拷到别处不做）。

### 从备份恢复

```sh
sudo systemctl stop luoli
B=/srv/luoli/backups/20261218-043000    # 要恢复的那一份
D=/srv/luoli/data
# 先删掉要换的库旁边的 -wal、-shm：留着的话会被当成新库的一部分，把库弄坏
sudo -u luoli rm -f $D/luoli.db-wal $D/luoli.db-shm $D/web.db-wal $D/web.db-shm $D/feeds.db-wal $D/feeds.db-shm $D/workers.db-wal $D/workers.db-shm $D/location.db-wal $D/location.db-shm
sudo -u luoli cp $B/luoli.db $B/web.db $B/feeds.db $B/workers.db $B/location.db $B/settings.json $D/
# 那时还没有 workers.db、location.db 的旧备份：cp 会说找不到它，别的照样拷；数据目录里的那一份另用 rm 删掉，启动时新建
# 提示词、插件、人设也要退回时（备份里有才有）：整个目录换掉，人设照 LUOLI_PROMPT 放回原处
sudo -u luoli sh -c "rm -rf $D/prompts && cp -a $B/prompts $D/"
sudo -u luoli sh -c "rm -rf $D/plugins && cp -a $B/plugins $D/"
sudo -u luoli cp $B/persona.md $D/persona.md
sudo systemctl start luoli
```

检索历史消息的索引（`search.db`）启动时自己和 `luoli.db` 对账，不用管。`telegram.db` 也不用管：等着补的图指着的消息在恢复的库里已经没有时，自己删掉那一条。`worker-files/` 也不用管：文件已经不在的编号，助手再发时会说不存在或已过期；没有记录的旧文件启动时自己清掉。

### 语义检索（可选）

她检索历史消息时，字面这一路不用装东西。要能按意思找（「谁推荐过吃辣的馆子」），另起一个 OpenAI 兼容的 embedding 服务，下面用 Ollama；只用 CPU 就够。

```sh
# 装：Arch 是 pacman -S ollama，别的系统见 https://ollama.com/download/linux；装好以后开机自启
sudo systemctl enable --now ollama
ollama pull embeddinggemma-2:270m
# 试一下：回一串数就是通了
curl -s http://127.0.0.1:11434/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2:270m","input":"你好"}' | head -c 200
```

然后在面板「设置 → 工具与服务 → 历史消息」里填接口地址 `http://127.0.0.1:11434/v1`、模型 `embeddinggemma-2:270m`，点「测试连接」，通了点「应用」。两个前缀默认就是这个模型的写法，不用改；换成别的模型时照它的模型卡改，没有前缀的清空。

- 应用以后在后台给已有的消息算向量，状态一行写着进度；一万条消息在 CPU 上一两分钟。
- Ollama 空闲几分钟会卸掉模型，之后第一次检索多等一两秒；超过 5 秒这一次就只有字面的结果。
- 换了地址、模型或文档前缀，全部重算。Ollama 停着时照常能用，只是没有语义这一路，恢复以后自己补算。

### 忘了密码

服务器上 `luoli passwd`：设新密码，所有设备退出登录（不发登录通知）。

### CLI

只能在服务器上用：`luoli cli`（以 luoli 的身份运行，读得到它的令牌文件）。导出请求记录：`luoli requests`。

### 看状态

```sh
systemctl status luoli
sudo journalctl -u luoli -n 50
```

## 8. 不要再套 Cloudflare 的代理

域名在 Cloudflare 上时，DNS 记录只做解析（灰色的云），不要开代理（橙色的云）：

- Cloudflare 的代理等后端回应最多 100 秒，长一点的请求会被它掐断；
- 它会把实时事件攒着不发，面板上看不到逐字的回复；
- 来源 IP 会变成 Cloudflare 的地址，限速和登录通知里的 IP 都不对了。

Caddy 自己就有证书和 https，不需要再加一层。
