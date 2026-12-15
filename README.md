# 阿里云实例守护

每隔 N 分钟查询实例状态，发现「已停止」就自动启动，带一个 Web 管理页面。

- 支持云服务器 ECS 和轻量应用服务器，可添加多个账号，中国站、国际站都能用。
- 在网页上添加 AccessKey，然后选地域、点「查询该地域的实例」，勾选要守护的实例即可。
- 每台实例可单独暂停守护：需要手动关机时先关掉开关，否则下一轮检查会把它重新开起来。
- 可选通知：钉钉、企业微信、飞书、Telegram 或通用 Webhook。启动成功时通知，失败时每小时最多提醒一次。
- 「试运行」模式：只记录状态，不真正启动，适合第一次验证。

## 部署（Debian + Docker）

```bash
mkdir -p /opt/aliyun-watchdog && cd /opt/aliyun-watchdog
# 放入 watchdog.mjs、public/、Dockerfile、docker-compose.yml
docker compose up -d --build
docker logs aliyun-watchdog | grep 初始管理员密码
```

页面只监听服务器本机的 `127.0.0.1:18080`。在自己电脑上执行：

```bash
ssh -N -L 18080:127.0.0.1:18080 你的服务器
```

然后打开 http://127.0.0.1:18080 。

如果要用域名直接访问，可以用 Caddy 反向代理并开启 HTTPS（`reverse_proxy 127.0.0.1:18080`），同时在 `docker-compose.yml` 里加上环境变量 `COOKIE_SECURE: "1"`。

数据（账号、实例、记录、登录密码）保存在 Docker 卷 `aliyun-watchdog-data` 里，升级（`docker compose up -d --build`）不会丢。

## 推荐的 RAM 权限（最小授权）

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ecs:DescribeInstances", "ecs:StartInstance", "swas-open:ListInstances", "swas-open:StartInstance"],
      "Resource": "*"
    }
  ]
}
```

## 忘记密码

```bash
cd /opt/aliyun-watchdog
docker compose exec watchdog rm /data/auth.json && docker compose restart
docker logs aliyun-watchdog | grep 初始管理员密码
```
