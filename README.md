# aliyun-watchdog · 阿里云实例守护

定时检查阿里云实例的运行状态，发现「已停止」就自动启动，带一个简单的 Web 管理页面。

适合这些情况：抢占式实例被回收后需要重新拉起、实例意外关机、希望服务器一直保持开机。

## 功能

- 支持 **云服务器 ECS** 和 **轻量应用服务器**
- 支持 **中国站**（aliyun.com）和 **国际站**（alibabacloud.com）账号，可以同时添加多个账号
- 网页上添加 AccessKey，按地域列出账号下的实例，勾选即可守护，不用手抄实例 ID
- 检查间隔可设，最短 1 分钟
- 每台实例可以单独暂停守护，方便手动关机维护
- 「试运行」模式：只记录、不启动，适合第一次验证
- 启动成功或失败时可以发通知：钉钉、企业微信、飞书、Telegram、通用 Webhook
- 单个文件实现，没有第三方依赖；Docker 镜像运行时内存约 25 MB

## 部署

需要一台装好 Docker 和 Docker Compose 的 Linux 服务器（Debian、Ubuntu 等都可以）。

### 1. 下载并启动

```bash
cd /opt
git clone https://github.com/hassyliu/aliyun-watchdog.git
cd aliyun-watchdog
docker compose up -d --build
```

### 2. 获取登录密码

首次启动时会随机生成管理员密码，打印在日志里：

```bash
docker logs aliyun-watchdog 2>&1 | grep 初始管理员密码
```

登录后可以在页面底部「设置」里修改密码。

如果想自己指定密码，在启动前编辑 `docker-compose.yml`，把 `ADMIN_PASSWORD` 那一行取消注释并填上密码。设置后每次启动都以它为准。

### 3. 打开网页

为了安全，网页默认 **只监听服务器本机** 的 `127.0.0.1:18080`，不对公网开放。有两种访问方式：

**方式一：SSH 隧道（推荐，最简单）**

在你自己的电脑上执行，窗口保持打开：

```bash
ssh -N -L 18080:127.0.0.1:18080 root@你的服务器IP
```

然后浏览器打开 http://127.0.0.1:18080

**方式二：域名 + HTTPS 反向代理**

如果有解析到这台服务器的域名，可以用 Caddy（自动申请证书）：

```
watchdog.example.com {
    reverse_proxy 127.0.0.1:18080
}
```

或 Nginx：

```nginx
server {
    listen 443 ssl;
    server_name watchdog.example.com;
    # ssl_certificate / ssl_certificate_key 按你的证书配置
    location / {
        proxy_pass http://127.0.0.1:18080;
        proxy_set_header Host $host;
    }
}
```

通过 HTTPS 访问时，在 `docker-compose.yml` 的 `environment` 里加上 `COOKIE_SECURE: "1"`，然后执行 `docker compose up -d`。

> 不建议把端口直接改成 `0.0.0.0` 暴露到公网：页面上保存着你的 AccessKey，用明文 HTTP 传输不安全。

### 修改端口

编辑 `docker-compose.yml` 中的 `"127.0.0.1:18080:8080"`，把 `18080` 改成你想要的端口，然后执行 `docker compose up -d`。

## 使用

### 第一步：准备 AccessKey（建议用 RAM 子账号）

不要使用主账号的 AccessKey。建议在 [RAM 访问控制](https://ram.console.aliyun.com/)（国际站为 [ram.console.alibabacloud.com](https://ram.console.alibabacloud.com/)）里新建一个用户，只授予下面这 4 个权限：

1. 「权限策略」→「创建权限策略」→「脚本编辑」，粘贴：

   ```json
   {
     "Version": "1",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": [
           "ecs:DescribeInstances",
           "ecs:StartInstance",
           "swas-open:ListInstances",
           "swas-open:StartInstance"
         ],
         "Resource": "*"
       }
     ]
   }
   ```

2. 「用户」→「创建用户」，勾选「OpenAPI 调用访问」，记下 AccessKey ID 和 Secret
3. 给这个用户授予刚才创建的策略

这样即使 AccessKey 泄露，别人也只能查看和开机，不能删除或修改你的实例。

### 第二步：添加账号

在「阿里云账号」里填写名称、选择站点（中国站或国际站），填入 AccessKey ID 和 Secret，点「添加账号」。

### 第三步：选择要守护的实例

在「守护的实例」下方：

1. 选择账号、类型（云服务器 ECS 或轻量应用服务器）、地域
2. 点「查询该地域的实例」，会列出这个地域下的全部实例
3. 勾选要守护的实例，点「守护选中的实例」

也可以直接在输入框里填实例 ID，点「添加」。

添加后会立即检查一次，之后按设置的间隔自动检查。

### 日常使用

- **状态**：实例列表显示每台实例最近一次检查的状态和时间，页面每 15 秒自动刷新。
- **立即检查**：页面右上角的按钮，不用等下一轮。
- **暂停守护**：需要手动关机维护时，先把那台实例的「守护」开关关掉，否则下一轮检查会把它重新开起来。维护完再打开。
- **移除**：不再守护这台实例，不会影响实例本身。

### 运行记录

运行记录 **只在有变化时** 写入，正常运行时不会每分钟写一条：

| 标签 | 什么时候出现 |
| --- | --- |
| 信息 | 实例状态发生变化（比如 Starting → Running）、暂停或开启守护 |
| 注意 | 检测到实例已停止、实例不存在 |
| 启动 | 已自动发送启动请求 |
| 错误 | 查询失败、启动失败（同一个错误只记录一次，恢复正常后才会重新记录） |

想确认程序在正常检查，看页面右上角的「上次」时间，或者实例状态下方的检查时间，它们每轮都会更新。

### 设置

| 设置 | 说明 |
| --- | --- |
| 检查间隔 | 1 到 1440 分钟，默认 1 分钟 |
| 试运行 | 勾选后只记录、不启动，页面顶部会有提示 |
| 通知 | 选择类型并填写地址，保存后可以点「发送测试通知」验证 |
| 修改密码 | 至少 8 位。如果在 `docker-compose.yml` 里设置了 `ADMIN_PASSWORD`，重启后会以环境变量为准 |

通知会在这两种情况发送：

- 自动启动成功
- 启动失败、查询失败、实例不存在。同一台实例的这类告警 **每小时最多发一次**，避免刷屏

各种通知怎么填：

| 类型 | 地址填什么 |
| --- | --- |
| 钉钉机器人 | 群设置 → 智能群助手 → 添加机器人 → 自定义，复制 Webhook 地址。安全设置选「自定义关键词」，关键词填 `阿里云` |
| 企业微信机器人 | 群聊 → 添加群机器人，复制 Webhook 地址 |
| 飞书机器人 | 群设置 → 群机器人 → 添加自定义机器人，复制 Webhook 地址 |
| Telegram | 地址填 `https://api.telegram.org/bot<你的Bot Token>/sendMessage`，chat_id 填接收消息的用户或群 ID |
| 通用 JSON | 任意地址，会 POST `{"text": "消息内容"}` |

所有通知都以 `【阿里云实例守护】` 开头。

## 维护

以下命令都在项目目录（如 `/opt/aliyun-watchdog`）下执行。

| 操作 | 命令 |
| --- | --- |
| 查看状态 | `docker compose ps` |
| 查看日志 | `docker compose logs -f` |
| 重启 | `docker compose restart` |
| 停止 | `docker compose stop` |
| 启动 | `docker compose up -d` |

### 升级

```bash
cd /opt/aliyun-watchdog
git pull
docker compose up -d --build
```

账号、实例和记录保存在 Docker 卷 `aliyun-watchdog-data` 里，升级、重建容器都不会丢失。

> 注意：不要执行 `docker compose down -v`。`-v` 会删除数据卷，所有配置都会丢失。

### 数据位置与备份

数据卷在宿主机上的路径一般是 `/var/lib/docker/volumes/aliyun-watchdog-data/_data/`，里面有 3 个文件：

| 文件 | 内容 |
| --- | --- |
| `config.json` | 账号（含 AccessKey）、守护的实例、设置 |
| `auth.json` | 登录密码的哈希值和会话密钥 |
| `events.json` | 运行记录（最近 300 条） |

备份：

```bash
docker run --rm -v aliyun-watchdog-data:/data -v "$PWD":/backup busybox \
  tar czf /backup/watchdog-backup-$(date +%F).tgz -C /data .
```

恢复：

```bash
docker compose stop
docker run --rm -v aliyun-watchdog-data:/data -v "$PWD":/backup busybox \
  sh -c "tar xzf /backup/watchdog-backup-日期.tgz -C /data && chown -R 1000:1000 /data"
docker compose start
```

### 忘记密码

```bash
docker compose exec watchdog rm /data/auth.json
docker compose restart
docker logs aliyun-watchdog 2>&1 | grep 初始管理员密码
```

只会重置登录密码，账号和实例配置不受影响。

### 卸载

```bash
cd /opt/aliyun-watchdog
docker compose down -v --rmi local    # 删除容器、镜像和数据卷（配置会全部删除）
cd .. && rm -rf aliyun-watchdog
```

## 常见问题

**为什么运行记录只有一条？**
运行记录只在状态变化时写入。实例一直正常运行时，不会有新记录。看页面右上角「上次」的时间就能确认程序在正常检查。

**我手动关机，为什么又被开起来了？**
这就是它的作用。手动关机前，先在页面上关掉这台实例的「守护」开关。

**启动失败，提示欠费或 `InvalidInstance.Arrears`？**
账号欠费导致的停机，需要先充值，程序无法绕过。充值后会在下一轮检查时自动启动。

**抢占式实例启动失败，提示库存不足？**
抢占式实例被回收后，可能暂时没有库存。程序会在每一轮检查时继续尝试，有库存后就会启动成功。

**查询失败，提示 `Forbidden.RAM` 或 `NoPermission`？**
RAM 用户缺少权限，按上面的「准备 AccessKey」授予 4 个权限即可。

**状态显示「找不到实例」？**
实例 ID 或地域填错了，或者实例已经释放，又或者这个实例不属于所选账号。

**中国站和国际站有什么区别？**
ECS 和轻量应用服务器在两个站点用同样的接口地址，所以用法完全一样。站点选项只用于在页面上区分账号。

**AccessKey 安全吗？**
AccessKey 保存在服务器的数据卷里，文件权限为 600，网页上只显示前后 4 位，Secret 不会再传回浏览器。能登录服务器 root 的人可以读到它，所以请使用只有上述 4 个权限的 RAM 子账号。

## 不用 Docker 运行

需要 Node.js 20 或更高版本：

```bash
git clone https://github.com/hassyliu/aliyun-watchdog.git
cd aliyun-watchdog
DATA_DIR=./data PORT=8080 node watchdog.mjs
```

可用的环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | 网页端口 |
| `DATA_DIR` | `./data` | 数据目录 |
| `ADMIN_PASSWORD` | 无 | 指定登录密码；不设置则首次启动时随机生成 |
| `COOKIE_SECURE` | 无 | 通过 HTTPS 访问时设为 `1` |
| `TZ` | 系统时区 | 日志和页面显示用的时区，Docker 镜像默认 `Asia/Shanghai` |

## 工作原理

程序每轮把同一账号、同一类型、同一地域的实例合并成一次查询（ECS 调用 `DescribeInstances`，轻量应用服务器调用 `ListInstances`，每次最多 100 台）。状态为 `Stopped` 时调用 `StartInstance`。请求使用阿里云 V3 签名（ACS3-HMAC-SHA256），直接调用 OpenAPI，不依赖阿里云 SDK。
